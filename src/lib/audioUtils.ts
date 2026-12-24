import type {
  AudioLevelSnapshot,
  PeerDeviceInfo,
  SinkCompatibilityInfo,
} from '../types/miclink.ts';

type SinkCapableAudioElement = HTMLAudioElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
  sinkId?: string;
};

export function getSinkIdCompatibility(): SinkCompatibilityInfo {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { supported: false, reason: 'Browser environment unavailable.' };
  }
  const probe = document.createElement('audio') as SinkCapableAudioElement;
  if (!('setSinkId' in probe) || typeof probe.setSinkId !== 'function') {
    return {
      supported: false,
      reason:
        'Your current browser does not support HTMLMediaElement.setSinkId(). Use Google Chrome or Microsoft Edge on Windows to route audio directly into VB-CABLE Input.',
    };
  }
  return { supported: true };
}

export function normalizeSinkId(sinkId: string): string {
  return !sinkId || sinkId === 'default' ? '' : sinkId;
}

export function getCurrentAudioSinkId(element: HTMLAudioElement | null): string {
  if (!element) return '';
  const sinkEl = element as SinkCapableAudioElement;
  return typeof sinkEl.sinkId === 'string' ? sinkEl.sinkId : '';
}

export function isStandardCableInput(label: string): boolean {
  return /cable input/i.test(label) && !/16ch/i.test(label);
}

export function isCableIn16ch(label: string): boolean {
  return /cable in 16ch/i.test(label);
}

export function filterAudioOutputDevices(devices: MediaDeviceInfo[]): MediaDeviceInfo[] {
  const outputs = devices.filter((d) => d.kind === 'audiooutput');
  const hasStandardCable = outputs.some((d) => isStandardCableInput(d.label || ''));
  if (!hasStandardCable) return outputs;
  return outputs.filter((d) => !isCableIn16ch(d.label || ''));
}

export async function applyOutputSinkId(
  element: HTMLAudioElement | null,
  sinkId: string
): Promise<{ ok: boolean; error?: string }> {
  if (!element) {
    return { ok: false, error: 'Audio output element is not ready.' };
  }
  const sinkEl = element as SinkCapableAudioElement;
  if (!('setSinkId' in sinkEl) || typeof sinkEl.setSinkId !== 'function') {
    return {
      ok: false,
      error: 'Output device selection is not supported in this browser.',
    };
  }
  const targetSinkId = normalizeSinkId(sinkId);
  try {
    await sinkEl.setSinkId(targetSinkId);
    return { ok: true };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unable to switch audio output device.';
    return { ok: false, error: message };
  }
}

export function preferOpusInSdp(sdp: string, lowLatency = true): string {
  const lines = sdp.split(/\r\n/);
  const mAudioIndex = lines.findIndex((line) => line.startsWith('m=audio '));
  if (mAudioIndex === -1) return sdp;

  // Locate Opus payload type
  let opusPayload: string | null = null;
  for (const line of lines) {
    const match = line.match(/^a=rtpmap:(\d+)\s+opus\/48000\/2/i);
    if (match) {
      opusPayload = match[1];
      break;
    }
  }
  if (!opusPayload) return sdp;

  // Move Opus payload type to the front of the m=audio line
  const parts = lines[mAudioIndex].split(' ');
  const header = parts.slice(0, 3);
  const payloads = parts.slice(3).filter((pt) => pt !== opusPayload);
  lines[mAudioIndex] = [...header, opusPayload, ...payloads].join(' ');

  // Tune fmtp parameters for clean mono voice & optional low latency
  const fmtpPrefix = `a=fmtp:${opusPayload} `;
  const fmtpIndex = lines.findIndex((line) => line.startsWith(fmtpPrefix));
  const desiredParams: Record<string, string> = {
    minptime: lowLatency ? '10' : '20',
    useinbandfec: '1',
    stereo: '0',
    'sprop-stereo': '0',
    usedtx: '0',
    maxaveragebitrate: '64000',
  };

  if (fmtpIndex !== -1) {
    const existingRaw = lines[fmtpIndex].slice(fmtpPrefix.length).trim();
    const map = new Map<string, string>();
    for (const pair of existingRaw.split(';')) {
      const trimmed = pair.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      map.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
    }
    for (const [k, v] of Object.entries(desiredParams)) {
      map.set(k, v);
    }
    const merged = Array.from(map.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join(';');
    lines[fmtpIndex] = `${fmtpPrefix}${merged}`;
  } else {
    const params = Object.entries(desiredParams)
      .map(([k, v]) => `${k}=${v}`)
      .join(';');
    lines.splice(mAudioIndex + 1, 0, `${fmtpPrefix}${params}`);
  }

  return lines.join('\r\n');
}

export function computeAudioLevels(
  analyser: AnalyserNode,
  buffer: Float32Array<ArrayBuffer>
): AudioLevelSnapshot {
  analyser.getFloatTimeDomainData(buffer);
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const sample = buffer[i];
    const abs = Math.abs(sample);
    if (abs > peak) peak = abs;
    sumSq += sample * sample;
  }
  const rms = Math.sqrt(sumSq / buffer.length);
  const dbfs = rms > 0.00001 ? Math.max(-60, Math.min(0, 20 * Math.log10(rms))) : -60;
  return {
    rms: Math.min(1, rms),
    peak: Math.min(1, peak),
    dbfs,
    clipping: peak >= 0.98,
  };
}

export function detectDeviceInfo(isSimulated = false): PeerDeviceInfo {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  let platform = 'Unknown OS';
  let browser = 'Browser';

  if (/iPhone/i.test(ua)) platform = 'iPhone (iOS)';
  else if (/iPad/i.test(ua)) platform = 'iPad (iPadOS)';
  else if (/Android/i.test(ua)) platform = 'Android';
  else if (/Windows/i.test(ua)) platform = 'Windows';
  else if (/Mac OS X/i.test(ua)) platform = 'macOS';
  else if (/Linux/i.test(ua)) platform = 'Linux';

  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/CriOS/i.test(ua) || /Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = 'Safari';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';

  const name = isSimulated
    ? `Preview Test Sender (${platform})`
    : `${platform} · ${browser}`;

  return { name, platform, browser, isSimulated };
}

export interface SyntheticTestStreamHandle {
  stream: MediaStream;
  stop: () => void;
  setMode: (mode: 'chime' | 'tone' | 'noise') => void;
  setGain: (gain: number) => void;
}

/**
 * Generates a clearly-labeled synthetic audio stream strictly for testing the
 * receiver pipeline (AudioContext, AnalyserNode, setSinkId, mute/unmute, WebRTC
 * loopback) when a physical microphone is unavailable.
 */
export function createSyntheticTestStream(
  initialMode: 'chime' | 'tone' | 'noise' = 'chime'
): SyntheticTestStreamHandle {
  const ctx = new AudioContext({ sampleRate: 48000 });
  const destination = ctx.createMediaStreamDestination();
  const masterGain = ctx.createGain();
  masterGain.gain.value = 0.22;
  masterGain.connect(destination);

  let mode: 'chime' | 'tone' | 'noise' = initialMode;
  let activeCleanup: (() => void) | null = null;
  let pulseInterval: number | null = null;

  const stopActiveSource = () => {
    if (pulseInterval !== null) {
      window.clearInterval(pulseInterval);
      pulseInterval = null;
    }
    if (activeCleanup) {
      activeCleanup();
      activeCleanup = null;
    }
  };

  const startMode = (nextMode: 'chime' | 'tone' | 'noise') => {
    stopActiveSource();
    mode = nextMode;

    if (mode === 'tone') {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = 440;
      const g = ctx.createGain();
      g.gain.value = 0.6;
      osc.connect(g);
      g.connect(masterGain);
      osc.start();
      activeCleanup = () => {
        try {
          osc.stop();
          osc.disconnect();
          g.disconnect();
        } catch {
          // ignore
        }
      };
      return;
    }

    if (mode === 'noise') {
      const length = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < length; i += 1) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.08) * 0.5;
      }
      const source = ctx.createBufferSource();
      source.buffer = buf;
      source.loop = true;
      source.connect(masterGain);
      source.start();
      activeCleanup = () => {
        try {
          source.stop();
          source.disconnect();
        } catch {
          // ignore
        }
      };
      return;
    }

    // Default: gentle studio chime pulse so VU meters visibly breathe
    const playPulse = () => {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(523.25, now); // C5
      osc.frequency.exponentialRampToValueAtTime(659.25, now + 0.14); // E5
      env.gain.setValueAtTime(0.0001, now);
      env.gain.exponentialRampToValueAtTime(0.75, now + 0.03);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
      osc.connect(env);
      env.connect(masterGain);
      osc.start(now);
      osc.stop(now + 0.45);
    };
    playPulse();
    pulseInterval = window.setInterval(playPulse, 1100);
    activeCleanup = () => {
      if (pulseInterval !== null) {
        window.clearInterval(pulseInterval);
        pulseInterval = null;
      }
    };
  };

  startMode(initialMode);

  return {
    stream: destination.stream,
    setMode: (nextMode) => startMode(nextMode),
    setGain: (gain) => {
      masterGain.gain.setTargetAtTime(Math.max(0, Math.min(1, gain)), ctx.currentTime, 0.02);
    },
    stop: () => {
      stopActiveSource();
      for (const track of destination.stream.getTracks()) {
        track.stop();
      }
      masterGain.disconnect();
      void ctx.close().catch(() => {});
    },
  };
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatCountdown(expiresAtIso: string | null): string {
  if (!expiresAtIso) return '—';
  const remainingSec = Math.max(0, Math.floor((Date.parse(expiresAtIso) - Date.now()) / 1000));
  if (remainingSec <= 0) return 'Expired';
  return formatDuration(remainingSec);
}

export function isWakeLockSupported(): boolean {
  return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
}

export async function acquireWakeLock(): Promise<WakeLockSentinel | null> {
  if (!isWakeLockSupported()) return null;
  try {
    return await navigator.wakeLock.request('screen');
  } catch {
    return null;
  }
}

export function mapMicErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) {
    return 'Unable to access microphone. Check browser permissions and try again.';
  }
  switch (err.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Microphone permission was denied. Allow microphone access in your browser site settings, then tap Retry.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No microphone was found on this device. Connect a microphone or check device audio settings.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Your microphone is busy or being used by another app. Close other call/recording apps and retry.';
    case 'OverconstrainedError':
      return 'The selected microphone does not support the requested audio settings. Try switching microphones.';
    case 'SecurityError':
      return 'Microphone capture requires a secure HTTPS connection (or localhost).';
    default:
      return err.message || 'Unexpected microphone error occurred.';
  }
}
