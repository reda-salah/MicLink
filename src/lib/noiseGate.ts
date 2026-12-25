export type EchoGateMode = 'off' | 'light' | 'medium' | 'strong';

export interface EchoGatePreset {
  thresholdDb: number;
  floorDb: number;
}

export const ECHO_GATE_PRESETS: Record<Exclude<EchoGateMode, 'off'>, EchoGatePreset> = {
  light: { thresholdDb: -46, floorDb: -30 },
  medium: { thresholdDb: -38, floorDb: -40 },
  strong: { thresholdDb: -30, floorDb: -48 },
};

export interface NoiseGateParams {
  enabled: boolean;
  thresholdDb: number;
  floorDb: number;
}

export interface NoiseGateStatus {
  open: boolean;
  levelDb: number;
}

const PROCESSOR_NAME = 'miclink-noise-gate';

// Runs entirely on the audio rendering thread so background tab timer throttling never stalls gating
const WORKLET_PROCESSOR_SOURCE = `
class MicLinkNoiseGateProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'thresholdDb', defaultValue: -38, minValue: -60, maxValue: -15, automationRate: 'k-rate' },
      { name: 'floorDb', defaultValue: -40, minValue: -60, maxValue: 0, automationRate: 'k-rate' }
    ];
  }

  constructor() {
    super();
    const sr = sampleRate || 48000;
    // 2nd-order Butterworth high-pass (~110 Hz) used solely in the side-chain detector
    const fc = 110;
    const q = 0.70710678;
    const w0 = (2 * Math.PI * fc) / sr;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;

    this.b0 = ((1 + cosW0) / 2) / a0;
    this.b1 = -(1 + cosW0) / a0;
    this.b2 = ((1 + cosW0) / 2) / a0;
    this.a1 = (-2 * cosW0) / a0;
    this.a2 = (1 - alpha) / a0;
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;

    // Attack ~5 ms, hold ~220 ms, release ~180 ms
    this.attackCoeff = Math.exp(-1 / Math.max(1, sr * 0.005));
    this.releaseCoeff = Math.exp(-1 / Math.max(1, sr * 0.18));
    this.holdSamples = Math.round(sr * 0.22);
    this.hysteresisDb = 5;

    this.isOpen = false;
    this.holdRemaining = 0;
    this.currentGain = 1.0;

    // Post UI telemetry at ~12 Hz
    this.postIntervalSamples = Math.round(sr / 12);
    this.samplesSincePost = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    if (!input || input.length === 0 || !input[0]) {
      for (let ch = 0; ch < output.length; ch += 1) {
        output[ch].fill(0);
      }
      return true;
    }

    const numChannels = input.length;
    const numFrames = output[0].length;
    const enabled = (parameters.enabled[0] || 0) >= 0.5;
    const thresholdDb = parameters.thresholdDb[0];
    const floorDb = parameters.floorDb[0];
    const floorGain = Math.pow(10, floorDb / 20);
    const closeThresholdDb = thresholdDb - this.hysteresisDb;

    // Compute side-chain RMS after 110 Hz high-pass filtering (audible audio remains unfiltered)
    let sumSq = 0;
    for (let i = 0; i < numFrames; i += 1) {
      let mono = 0;
      for (let ch = 0; ch < numChannels; ch += 1) {
        mono += input[ch][i];
      }
      mono /= numChannels;

      const hp =
        this.b0 * mono +
        this.b1 * this.x1 +
        this.b2 * this.x2 -
        this.a1 * this.y1 -
        this.a2 * this.y2;
      this.x2 = this.x1;
      this.x1 = mono;
      this.y2 = this.y1;
      this.y1 = hp;

      sumSq += hp * hp;
    }

    const rms = Math.sqrt(sumSq / Math.max(1, numFrames));
    const levelDb = 20 * Math.log10(Math.max(rms, 1e-6));

    if (!enabled) {
      this.isOpen = true;
      this.holdRemaining = 0;
    } else if (levelDb >= thresholdDb) {
      this.isOpen = true;
      this.holdRemaining = this.holdSamples;
    } else if (this.isOpen) {
      if (levelDb >= closeThresholdDb) {
        this.holdRemaining = this.holdSamples;
      } else if (this.holdRemaining > 0) {
        this.holdRemaining = Math.max(0, this.holdRemaining - numFrames);
      } else {
        this.isOpen = false;
      }
    }

    const targetGain = !enabled || this.isOpen ? 1.0 : floorGain;
    let g = this.currentGain;

    for (let i = 0; i < numFrames; i += 1) {
      const coeff = targetGain > g ? this.attackCoeff : this.releaseCoeff;
      g = coeff * g + (1 - coeff) * targetGain;
      for (let ch = 0; ch < output.length; ch += 1) {
        const src = input[ch] || input[0];
        output[ch][i] = src[i] * g;
      }
    }
    this.currentGain = g;

    this.samplesSincePost += numFrames;
    if (this.samplesSincePost >= this.postIntervalSamples) {
      this.samplesSincePost = 0;
      this.port.postMessage({
        open: !enabled || this.isOpen,
        levelDb,
      });
    }

    return true;
  }
}

registerProcessor('${PROCESSOR_NAME}', MicLinkNoiseGateProcessor);
`;

const loadedContexts = new WeakMap<AudioContext, Promise<boolean>>();

export function clampGateThreshold(db: number): number {
  if (!Number.isFinite(db)) return -38;
  return Math.min(-15, Math.max(-60, Math.round(db)));
}

export function clampCalibrationThreshold(peakDb: number): number {
  if (!Number.isFinite(peakDb)) return -38;
  return Math.min(-18, Math.max(-52, Math.round(peakDb + 5)));
}

export function resolveGateParams(
  mode: EchoGateMode,
  customThresholdDb?: number
): NoiseGateParams {
  if (mode === 'off') {
    return {
      enabled: false,
      thresholdDb: clampGateThreshold(customThresholdDb ?? -38),
      floorDb: -40,
    };
  }
  const preset = ECHO_GATE_PRESETS[mode];
  return {
    enabled: true,
    thresholdDb: clampGateThreshold(customThresholdDb ?? preset.thresholdDb),
    floorDb: preset.floorDb,
  };
}

async function ensureWorkletModuleLoaded(ctx: AudioContext): Promise<boolean> {
  if (
    typeof AudioWorkletNode === 'undefined' ||
    !ctx.audioWorklet ||
    typeof ctx.audioWorklet.addModule !== 'function'
  ) {
    return false;
  }

  const cached = loadedContexts.get(ctx);
  if (cached) return cached;

  const loadPromise = (async () => {
    let url: string | null = null;
    try {
      const blob = new Blob([WORKLET_PROCESSOR_SOURCE], { type: 'application/javascript' });
      url = URL.createObjectURL(blob);
      await ctx.audioWorklet.addModule(url);
      return true;
    } catch {
      return false;
    } finally {
      if (url) {
        URL.revokeObjectURL(url);
      }
    }
  })();

  loadedContexts.set(ctx, loadPromise);
  return loadPromise;
}

export function applyNoiseGateParams(
  node: AudioWorkletNode | null,
  ctx: AudioContext | null,
  params: NoiseGateParams
): void {
  if (!node || !ctx) return;
  try {
    const now = ctx.currentTime;
    node.parameters.get('enabled')?.setValueAtTime(params.enabled ? 1 : 0, now);
    node.parameters.get('thresholdDb')?.setValueAtTime(clampGateThreshold(params.thresholdDb), now);
    node.parameters.get('floorDb')?.setValueAtTime(params.floorDb, now);
  } catch {
    // Ignore parameter errors if context is closing
  }
}

export async function createNoiseGateNode(
  ctx: AudioContext,
  initialParams: NoiseGateParams,
  onStatus?: (status: NoiseGateStatus) => void
): Promise<AudioWorkletNode | null> {
  const loaded = await ensureWorkletModuleLoaded(ctx);
  if (!loaded || ctx.state === 'closed') {
    return null;
  }

  try {
    const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
    });
    applyNoiseGateParams(node, ctx, initialParams);
    if (onStatus) {
      node.port.onmessage = (event: MessageEvent<unknown>) => {
        const data = event.data as Partial<NoiseGateStatus> | null;
        if (!data || typeof data.open !== 'boolean' || typeof data.levelDb !== 'number') {
          return;
        }
        onStatus({ open: data.open, levelDb: data.levelDb });
      };
    }
    return node;
  } catch {
    return null;
  }
}

export function disposeNoiseGateNode(node: AudioWorkletNode | null): void {
  if (!node) return;
  try {
    node.port.onmessage = null;
  } catch {
    // ignore
  }
  try {
    node.disconnect();
  } catch {
    // ignore
  }
}
