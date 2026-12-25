import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Mic,
  MicOff,
  Moon,
  PhoneOff,
  RefreshCw,
  Sliders,
  Square,
  Sun,
  Volume2,
  VolumeX,
  Wifi,
} from 'lucide-react';
import { AppFooter } from '../components/AppFooter.tsx';
import { AudioMeter } from '../components/AudioMeter.tsx';
import { MicLinkLogo } from '../components/MicLinkLogo.tsx';
import { QrCodePlate } from '../components/QrCodePlate.tsx';
import { SettingsDrawer } from '../components/SettingsDrawer.tsx';
import { VbCableGuide } from '../components/VbCableGuide.tsx';
import { usePreferences } from '../lib/preferences.tsx';
import {
  createSession,
  deleteSession,
  fetchIceConfig,
  fetchRuntimeInfo,
  kickMobilePeer,
  regenerateSession,
} from '../lib/api.ts';
import {
  applyOutputSinkId,
  createSyntheticTestStream,
  filterAudioOutputDevices,
  formatCountdown,
  formatDuration,
  getCurrentAudioSinkId,
  getSinkIdCompatibility,
  isStandardCableInput,
  normalizeSinkId,
  preferOpusInSdp,
  type SyntheticTestStreamHandle,
} from '../lib/audioUtils.ts';
import {
  ECHO_GATE_PRESETS,
  applyNoiseGateParams,
  clampCalibrationThreshold,
  clampGateThreshold,
  createNoiseGateNode,
  disposeNoiseGateNode,
  resolveGateParams,
  type EchoGateMode,
  type NoiseGateStatus,
} from '../lib/noiseGate.ts';
import { SignalingClient, type SignalingStatus } from '../lib/signalingClient.ts';
import { WebRTCStatsMonitor } from '../lib/webrtcStats.ts';
import type {
  AppliedAudioConstraintsReport,
  AudioProcessingSettings,
  IceConfigResponse,
  MicSessionResponse,
  PeerDeviceInfo,
  SessionLifecycleState,
  SignalingMessage,
  WebRTCMetrics,
} from '../types/miclink.ts';

type DesktopTab = 'session' | 'guide';

const INITIAL_PROCESSING: AudioProcessingSettings = {
  noiseSuppression: true,
  echoCancellation: false,
  autoGainControl: false,
  inputGain: 1.0,
  preferOpusLowLatency: true,
};

const EMPTY_METRICS: WebRTCMetrics = {
  rttMs: null,
  jitterMs: null,
  packetLossPct: null,
  bitrateKbps: null,
  codec: null,
  sampleRate: null,
  candidateType: null,
  qualityLabel: 'Measuring',
  lastUpdated: 0,
};

const MAX_WEBRTC_RETRIES = 3;
const AUDIO_PREFS_STORAGE_KEY = 'miclink:audioPrefs:v1';

interface StoredAudioPrefs {
  selectedSinkId?: string;
  userSelectedSink?: boolean;
  outputVolume?: number;
  processing?: Partial<AudioProcessingSettings>;
  echoGateMode?: EchoGateMode;
  echoGateThresholdDb?: number;
}

function isValidEchoGateMode(value: unknown): value is EchoGateMode {
  return value === 'off' || value === 'light' || value === 'medium' || value === 'strong';
}

type SinkCapableAudioContext = AudioContext & {
  sinkId?: string | { type?: string };
  setSinkId?: (sinkId: string | { type: string }) => Promise<void>;
};

function supportsAudioContextSinkId(): boolean {
  if (typeof window === 'undefined' || typeof AudioContext === 'undefined') {
    return false;
  }
  return typeof (AudioContext.prototype as SinkCapableAudioContext).setSinkId === 'function';
}

function readAudioContextSinkId(ctx: AudioContext | null): string {
  if (!ctx) return '';
  const sinkId = (ctx as SinkCapableAudioContext).sinkId;
  if (typeof sinkId === 'string') return sinkId;
  if (sinkId && typeof sinkId === 'object' && sinkId.type === 'none') return 'none';
  return '';
}

function loadStoredAudioPrefs(): StoredAudioPrefs {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(AUDIO_PREFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredAudioPrefs;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function DesktopPage() {
  const { lang, theme, toggleTheme, toggleLang, t } = usePreferences();
  const initialPrefs = useMemo(() => loadStoredAudioPrefs(), []);
  const [activeTab, setActiveTab] = useState<DesktopTab>('session');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [session, setSession] = useState<MicSessionResponse | null>(null);
  const [lifecycle, setLifecycle] = useState<SessionLifecycleState>('idle');
  const [signalingStatus, setSignalingStatus] = useState<SignalingStatus>('idle');
  const [, setStatusMessage] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [ttlMinutes, setTtlMinutes] = useState(60);
  const [iceConfig, setIceConfig] = useState<IceConfigResponse | null>(null);

  const [mobileDevice, setMobileDevice] = useState<PeerDeviceInfo | null>(null);
  const [mobileMuted, setMobileMuted] = useState(false);
  const [mobileIsTestTone, setMobileIsTestTone] = useState(false);
  const [mobileAppliedConstraints, setMobileAppliedConstraints] =
    useState<AppliedAudioConstraintsReport | null>(null);
  const [mobileInputGainSupported, setMobileInputGainSupported] = useState(true);

  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [outputMuted, setOutputMuted] = useState(false);
  const [outputVolume, setOutputVolume] = useState<number>(() => {
    const v = initialPrefs.outputVolume;
    return typeof v === 'number' && Number.isFinite(v)
      ? Math.max(0, Math.min(1.5, v))
      : 1.0;
  }); // 0..1.5
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  const [processing, setProcessing] = useState<AudioProcessingSettings>(() => ({
    ...INITIAL_PROCESSING,
    ...(initialPrefs.processing || {}),
    inputGain:
      typeof initialPrefs.processing?.inputGain === 'number'
        ? Math.max(0.5, Math.min(2.0, initialPrefs.processing.inputGain))
        : INITIAL_PROCESSING.inputGain,
  }));

  const [echoGateMode, setEchoGateMode] = useState<EchoGateMode>(() =>
    isValidEchoGateMode(initialPrefs.echoGateMode) ? initialPrefs.echoGateMode : 'off'
  );
  const [echoGateThresholdDb, setEchoGateThresholdDb] = useState<number>(() =>
    typeof initialPrefs.echoGateThresholdDb === 'number'
      ? clampGateThreshold(initialPrefs.echoGateThresholdDb)
      : ECHO_GATE_PRESETS.medium.thresholdDb
  );
  const [gateStatus, setGateStatus] = useState<NoiseGateStatus>({ open: true, levelDb: -60 });
  const [calibrating, setCalibrating] = useState(false);

  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedSinkId, setSelectedSinkId] = useState<string>(() =>
    typeof initialPrefs.selectedSinkId === 'string' && initialPrefs.selectedSinkId.length > 0
      ? initialPrefs.selectedSinkId
      : 'default'
  );
  const [checkingDevices, setCheckingDevices] = useState(false);
  const [sinkError, setSinkError] = useState<string | null>(null);
  const [autoCablePending, setAutoCablePending] = useState<boolean>(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('autoCable') === '1'
  );
  const [autoCableNeedsLabels, setAutoCableNeedsLabels] = useState(false);
  const [autoCableNotice, setAutoCableNotice] = useState(false);
  const [unlockingLabels, setUnlockingLabels] = useState(false);
  const [micPermissionGranted, setMicPermissionGranted] = useState(false);
  const [micPermissionDenied, setMicPermissionDenied] = useState(false);
  const [sinkRoutingFailed, setSinkRoutingFailed] = useState(false);
  const audioCtxSinkSupported = useMemo(() => supportsAudioContextSinkId(), []);
  const sinkCompat = useMemo(() => {
    const elCompat = getSinkIdCompatibility();
    if (audioCtxSinkSupported) {
      return { supported: true };
    }
    return elCompat;
  }, [audioCtxSinkSupported]);
  const sinkRoutingBlocked = !sinkCompat.supported || sinkRoutingFailed;

  const [metrics, setMetrics] = useState<WebRTCMetrics>(EMPTY_METRICS);
  const [connectedSince, setConnectedSince] = useState<number | null>(null);
  const [showFullUrl, setShowFullUrl] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [countdownText, setCountdownText] = useState('—');
  const [copied, setCopied] = useState(false);

  // Local test sound state (for verifying output device routing)
  const [testRunning, setTestRunning] = useState(false);
  const [testStream, setTestStream] = useState<MediaStream | null>(null);
  const testHandleRef = useRef<SyntheticTestStreamHandle | null>(null);

  // Core refs
  const signalingRef = useRef<SignalingClient | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const iceQueueRef = useRef<RTCIceCandidateInit[]>([]);
  const statsMonitorRef = useRef(new WebRTCStatsMonitor());
  const webrtcRetryCountRef = useRef(0);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const remoteKeepAliveRef = useRef<HTMLAudioElement | null>(null);
  const gainCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const gainDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const gainSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const gateNodeRef = useRef<AudioWorkletNode | null>(null);
  const echoGateModeRef = useRef<EchoGateMode>(echoGateMode);
  const echoGateThresholdRef = useRef<number>(echoGateThresholdDb);
  const calibratingRef = useRef(false);
  const calibrationPeakRef = useRef(-60);
  const calibrationTimerRef = useRef<number | null>(null);
  const processingRef = useRef(processing);
  const iceConfigRef = useRef(iceConfig);
  const autoCablePendingRef = useRef(autoCablePending);
  const sinkCompatSupportedRef = useRef(sinkCompat.supported);
  const autoStartTriggeredRef = useRef(false);
  const userSelectedSinkRef = useRef(Boolean(initialPrefs.userSelectedSink));
  const selectedSinkIdRef = useRef(selectedSinkId);
  const outputMutedRef = useRef(outputMuted);
  const outputVolumeRef = useRef(outputVolume);
  const sinkReadyRef = useRef(false);
  const isSwitchingSinkRef = useRef(false);
  const devicesResolvedRef = useRef(false);
  const refreshOutputDevicesPromiseRef = useRef<Promise<void> | null>(null);
  const standardCableIdRef = useRef<string | null>(null);

  processingRef.current = processing;
  iceConfigRef.current = iceConfig;
  autoCablePendingRef.current = autoCablePending;
  sinkCompatSupportedRef.current = sinkCompat.supported;
  selectedSinkIdRef.current = selectedSinkId;
  outputMutedRef.current = outputMuted;
  outputVolumeRef.current = outputVolume;
  echoGateModeRef.current = echoGateMode;
  echoGateThresholdRef.current = echoGateThresholdDb;

  const activePlaybackStream = testRunning ? testStream : remoteStream;
  const needsGainBoost = outputVolume > 1.01;
  const graphNeedsRebuild = audioCtxSinkSupported ? false : needsGainBoost;

  // Compute display URL (prefer configured APP_URL, else current origin)
  const connectUrl = useMemo(() => {
    if (!session) return '';
    return session.connectUrl;
  }, [session]);

  const maskedConnectUrl = useMemo(() => {
  if (!connectUrl) return '';
  return connectUrl.replace(/([?&]token=)[^&]+/, '$1••••••');
  }, [connectUrl]);

  const isDesktopCompanion = Boolean(
    typeof window !== 'undefined' && window.miclinkDesktop?.isDesktopApp
  );

  const virtualMicOutputDevice = useMemo(
    () =>
      outputDevices.find((d) => isStandardCableInput(d.label || '')) ??
      outputDevices.find((d) =>
        /miclink.*(virtual|input|mic|cable)|cable input|vb-audio/i.test(d.label || '')
      ) ??
      null,
    [outputDevices]
  );

  const vbCableDetected = Boolean(virtualMicOutputDevice);

  const selectedOutputDevice = useMemo(
    () => outputDevices.find((d) => d.deviceId === selectedSinkId) ?? null,
    [outputDevices, selectedSinkId]
  );

  const isSelectedOutputVirtualCable = useMemo(
    () => /cable|vb-audio/i.test(selectedOutputDevice?.label || ''),
    [selectedOutputDevice]
  );

  const deviceLabelsHidden = useMemo(() => {
    if (vbCableDetected) return false;
    const nonDefault = outputDevices.filter((d) => d.deviceId && d.deviceId !== 'default');
    const hasAnyLabel = (nonDefault.length > 0 ? nonDefault : outputDevices).some((d) =>
      Boolean((d.label || '').trim())
    );
    if (hasAnyLabel || micPermissionGranted) return false;
    return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
  }, [outputDevices, vbCableDetected, micPermissionGranted]);

  // Initial diagnostics fetch
  useEffect(() => {
    void fetchIceConfig()
      .then((cfg) => setIceConfig(cfg))
      .catch(() => {});
    void fetchRuntimeInfo()
      .then((info) => {
        setTtlMinutes(info.defaultTtlMinutes || 60);
      })
      .catch(() => {});
  }, []);

  // Persist audio preferences and selected output device (never stores session tokens)
  useEffect(() => {
    try {
      const payload: StoredAudioPrefs = {
        selectedSinkId,
        userSelectedSink: userSelectedSinkRef.current,
        outputVolume,
        processing,
        echoGateMode,
        echoGateThresholdDb,
      };
      window.localStorage.setItem(AUDIO_PREFS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }, [selectedSinkId, outputVolume, processing, echoGateMode, echoGateThresholdDb]);

  const handleGateStatus = useCallback((status: NoiseGateStatus) => {
    if (calibratingRef.current) {
      calibrationPeakRef.current = Math.max(calibrationPeakRef.current, status.levelDb);
    }
    if (echoGateModeRef.current !== 'off' || calibratingRef.current) {
      setGateStatus(status);
    }
  }, []);

  const attachNoiseGate = useCallback(
    (
      ctx: AudioContext,
      src: MediaStreamAudioSourceNode,
      gain: GainNode,
      isCancelled: () => boolean
    ) => {
      disposeNoiseGateNode(gateNodeRef.current);
      gateNodeRef.current = null;
      const initialParams = resolveGateParams(
        echoGateModeRef.current,
        echoGateThresholdRef.current
      );
      void createNoiseGateNode(ctx, initialParams, handleGateStatus).then((gateNode) => {
        if (!gateNode) return;
        if (
          isCancelled() ||
          gainCtxRef.current !== ctx ||
          gainSourceRef.current !== src ||
          gainNodeRef.current !== gain
        ) {
          disposeNoiseGateNode(gateNode);
          return;
        }
        try {
          applyNoiseGateParams(
            gateNode,
            ctx,
            resolveGateParams(echoGateModeRef.current, echoGateThresholdRef.current)
          );
          src.connect(gateNode);
          gateNode.connect(gain);
          src.disconnect(gain);
          gateNodeRef.current = gateNode;
        } catch {
          disposeNoiseGateNode(gateNode);
        }
      });
    },
    [handleGateStatus]
  );

  // Sync live noise gate parameters without rebuilding the AudioContext graph
  useEffect(() => {
    applyNoiseGateParams(
      gateNodeRef.current,
      gainCtxRef.current,
      resolveGateParams(echoGateMode, echoGateThresholdDb)
    );
  }, [echoGateMode, echoGateThresholdDb]);

  // Clear pending echo calibration timer on unmount
  useEffect(() => {
    return () => {
      if (calibrationTimerRef.current !== null) {
        window.clearTimeout(calibrationTimerRef.current);
        calibrationTimerRef.current = null;
      }
      calibratingRef.current = false;
    };
  }, []);

  const handleSelectEchoGateMode = useCallback((mode: EchoGateMode) => {
    setEchoGateMode(mode);
    if (mode === 'off') {
      if (calibrationTimerRef.current !== null) {
        window.clearTimeout(calibrationTimerRef.current);
        calibrationTimerRef.current = null;
      }
      calibratingRef.current = false;
      setCalibrating(false);
    } else {
      setEchoGateThresholdDb(ECHO_GATE_PRESETS[mode].thresholdDb);
    }
  }, []);

  const handleStartEchoCalibration = useCallback(() => {
    if (!activePlaybackStream || echoGateModeRef.current === 'off') return;
    if (calibrationTimerRef.current !== null) {
      window.clearTimeout(calibrationTimerRef.current);
    }
    calibrationPeakRef.current = -60;
    calibratingRef.current = true;
    setCalibrating(true);
    calibrationTimerRef.current = window.setTimeout(() => {
      calibrationTimerRef.current = null;
      calibratingRef.current = false;
      setCalibrating(false);
      setEchoGateThresholdDb(clampCalibrationThreshold(calibrationPeakRef.current));
    }, 2000);
  }, [activePlaybackStream]);

  // Enumerate output audio devices and auto-route inside Desktop Companion
  const refreshOutputDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      devicesResolvedRef.current = true;
      return;
    }
    const run = async () => {
      setCheckingDevices(true);
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const outputs = filterAudioOutputDevices(devices);
        setOutputDevices(outputs);

        const nonDefault = outputs.filter((d) => d.deviceId && d.deviceId !== 'default');
        const standardCable = nonDefault.find((d) => isStandardCableInput(d.label || ''));
        standardCableIdRef.current = standardCable?.deviceId ?? null;
        const preferredCable =
          standardCable ??
          nonDefault.find((d) =>
            /miclink.*(virtual|input|mic|cable)|cable input|vb-audio/i.test(d.label || '')
          );

        // Handle ?autoCable=1 launch from the Windows Helper
        if (autoCablePendingRef.current) {
          if (preferredCable?.deviceId) {
            autoCablePendingRef.current = false;
            setAutoCablePending(false);
            setAutoCableNeedsLabels(false);
            setAutoCableNotice(true);
            setSinkError(null);
            selectedSinkIdRef.current = preferredCable.deviceId;
            setSelectedSinkId(preferredCable.deviceId);
            if (audioCtxSinkSupported) {
              const activeCtx = gainCtxRef.current as SinkCapableAudioContext | null;
              if (activeCtx && typeof activeCtx.setSinkId === 'function') {
                sinkReadyRef.current = false;
                if (gainNodeRef.current) {
                  gainNodeRef.current.gain.setValueAtTime(0, activeCtx.currentTime);
                }
                void activeCtx
                  .setSinkId(normalizeSinkId(preferredCable.deviceId))
                  .then(() => {
                    sinkReadyRef.current = true;
                    setSinkRoutingFailed(false);
                    setSinkError(null);
                    if (gainNodeRef.current) {
                      const nextGain = outputMutedRef.current ? 0 : outputVolumeRef.current;
                      gainNodeRef.current.gain.setTargetAtTime(
                        nextGain,
                        activeCtx.currentTime,
                        0.01
                      );
                    }
                  })
                  .catch((err) => {
                    sinkReadyRef.current = false;
                    setSinkRoutingFailed(true);
                    setSinkError(
                      err instanceof Error ? err.message : 'Unable to switch audio output device.'
                    );
                    setAutoplayBlocked(false);
                  });
              }
            } else if (audioElRef.current && sinkCompatSupportedRef.current) {
              sinkReadyRef.current = false;
              audioElRef.current.muted = true;
              audioElRef.current.volume = 0;
              void applyOutputSinkId(audioElRef.current, preferredCable.deviceId).then((res) => {
                if (!res.ok) {
                  sinkReadyRef.current = false;
                  setSinkRoutingFailed(true);
                  setSinkError(res.error || null);
                  setAutoplayBlocked(false);
                  if (audioElRef.current) {
                    audioElRef.current.muted = true;
                    audioElRef.current.volume = 0;
                    audioElRef.current.pause();
                  }
                } else {
                  setSinkRoutingFailed(false);
                }
              });
            } else if (audioElRef.current) {
              sinkReadyRef.current = false;
              audioElRef.current.muted = true;
              audioElRef.current.volume = 0;
              audioElRef.current.pause();
            }
            if (typeof window !== 'undefined') {
              const url = new URL(window.location.href);
              if (url.searchParams.has('autoCable')) {
                url.searchParams.delete('autoCable');
                const cleanUrl = `${url.pathname}${url.search}${url.hash}`;
                window.history.replaceState({}, '', cleanUrl);
              }
            }
            return;
          }
          const labelsHidden =
            nonDefault.length === 0 || nonDefault.every((d) => !(d.label || '').trim());
          setAutoCableNeedsLabels(labelsHidden);
        }

        const currentSink = selectedSinkIdRef.current || 'default';
        let nextSink = currentSink;
        // Fall back to standard CABLE Input (or 'default') if a previously saved device is gone
        if (currentSink !== 'default' && nonDefault.length > 0) {
          const exists = nonDefault.some((d) => d.deviceId === currentSink);
          if (!exists) {
            userSelectedSinkRef.current = false;
            nextSink = standardCable?.deviceId || 'default';
          }
        }
        // Smart default: auto-select standard CABLE Input when user hasn't manually picked a device
        if (nextSink === 'default' && !userSelectedSinkRef.current && standardCable?.deviceId) {
          nextSink = standardCable.deviceId;
        }
        // Inside the single-installer Windows Desktop App, automatically route
        // incoming phone audio to the bundled virtual microphone so it never
        // leaks out of laptop speakers.
        if (
          nextSink === 'default' &&
          !userSelectedSinkRef.current &&
          typeof window !== 'undefined' &&
          window.miclinkDesktop?.isDesktopApp &&
          preferredCable?.deviceId
        ) {
          nextSink = preferredCable.deviceId;
        }
        selectedSinkIdRef.current = nextSink;
        setSelectedSinkId(nextSink);
      } catch {
        // Ignore permission/device listing errors
      } finally {
        devicesResolvedRef.current = true;
        setCheckingDevices(false);
      }
    };

    const promise = run();
    refreshOutputDevicesPromiseRef.current = promise;
    try {
      await promise;
    } finally {
      if (refreshOutputDevicesPromiseRef.current === promise) {
        refreshOutputDevicesPromiseRef.current = null;
      }
    }
  }, [audioCtxSinkSupported]);

  const handleUnlockLabelsForAutoCable = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return;
    }
    setUnlockingLabels(true);
    setSinkError(null);
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      setMicPermissionGranted(true);
      setMicPermissionDenied(false);
    } catch (err) {
      if (
        err instanceof DOMException &&
        (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
      ) {
        setMicPermissionDenied(true);
      }
      setSinkError(null);
    } finally {
      if (stream) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
      }
      setUnlockingLabels(false);
    }
    await refreshOutputDevices();
  }, [refreshOutputDevices]);

  useEffect(() => {
    void refreshOutputDevices();
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (md?.addEventListener) {
      md.addEventListener('devicechange', refreshOutputDevices);
      return () => md.removeEventListener('devicechange', refreshOutputDevices);
    }
    return undefined;
  }, [refreshOutputDevices]);

  // Chromium workaround (crbug/933677): always attach raw remote WebRTC stream
  // to an active muted <audio> element so Chromium decodes audio frames for
  // AnalyserNode and Web Audio graphs reliably.
  useEffect(() => {
    const keepAlive = remoteKeepAliveRef.current;
    if (!keepAlive) return;
    if (!remoteStream) {
      keepAlive.srcObject = null;
      return;
    }
    keepAlive.srcObject = remoteStream;
    keepAlive.muted = true;
    void keepAlive.play().catch(() => {});
  }, [remoteStream]);

  // Route active playback stream through AudioContext.setSinkId (Chrome 110+) for all volume
  // levels so Windows WASAPI reliably honors the selected output device; fall back to
  // HTMLMediaElement.setSinkId only on browsers without AudioContext.setSinkId.
  useEffect(() => {
    const audioEl = audioElRef.current;

    const cleanupGraph = () => {
      if (gateNodeRef.current) {
        disposeNoiseGateNode(gateNodeRef.current);
        gateNodeRef.current = null;
      }
      if (gainSourceRef.current) {
        try {
          gainSourceRef.current.disconnect();
        } catch {
          // ignore
        }
        gainSourceRef.current = null;
      }
      if (gainNodeRef.current) {
        try {
          gainNodeRef.current.disconnect();
        } catch {
          // ignore
        }
        gainNodeRef.current = null;
      }
      if (gainDestRef.current) {
        gainDestRef.current = null;
      }
      if (gainCtxRef.current) {
        void gainCtxRef.current.close().catch(() => {});
        gainCtxRef.current = null;
      }
    };

    if (!activePlaybackStream) {
      sinkReadyRef.current = false;
      cleanupGraph();
      if (audioEl) {
        audioEl.muted = true;
        audioEl.volume = 0;
        audioEl.pause();
        audioEl.srcObject = null;
      }
      setAutoplayBlocked(false);
      return;
    }

    let cancelled = false;

    const wirePlayback = async () => {
      sinkReadyRef.current = false;
      cleanupGraph();

      if (audioEl) {
        audioEl.muted = true;
        audioEl.volume = 0;
        audioEl.pause();
        audioEl.srcObject = null;
      }

      // Never play phone audio through laptop speakers if setSinkId is unsupported.
      if (!sinkCompat.supported) {
        if (!cancelled) setAutoplayBlocked(false);
        return;
      }

      // Wait once for initial device enumeration before auto-playing on 'default'
      if ((selectedSinkIdRef.current || 'default') === 'default' && !devicesResolvedRef.current) {
        await (refreshOutputDevicesPromiseRef.current ?? refreshOutputDevices());
        if (cancelled) return;
      }

      let targetSinkId = selectedSinkIdRef.current || 'default';
      if (targetSinkId === 'default' && standardCableIdRef.current) {
        if (!userSelectedSinkRef.current) {
          targetSinkId = standardCableIdRef.current;
          selectedSinkIdRef.current = targetSinkId;
          setSelectedSinkId(targetSinkId);
        } else {
          // Do not unmute/play on 'default' while CABLE Input is available
          if (!cancelled) setAutoplayBlocked(false);
          return;
        }
      }

      const normalizedTarget = normalizeSinkId(targetSinkId);

      // Primary path: AudioContext.setSinkId -> MediaStreamSource -> GainNode -> ctx.destination
      if (audioCtxSinkSupported) {
        let ctx: SinkCapableAudioContext;
        try {
          ctx = new (AudioContext as unknown as new (
            options?: AudioContextOptions & { sinkId?: string }
          ) => SinkCapableAudioContext)({ sinkId: normalizedTarget });
        } catch {
          ctx = new AudioContext() as SinkCapableAudioContext;
        }

        const src = ctx.createMediaStreamSource(activePlaybackStream);
        const gain = ctx.createGain();
        // Keep gain at 0 until setSinkId resolves cleanly
        gain.gain.value = 0;
        src.connect(gain);
        gain.connect(ctx.destination);

        gainCtxRef.current = ctx;
        gainSourceRef.current = src;
        gainNodeRef.current = gain;
        gainDestRef.current = null;

        if (typeof ctx.setSinkId === 'function') {
          try {
            await ctx.setSinkId(normalizedTarget);
          } catch (err) {
            if (cancelled) return;
            if (targetSinkId !== 'default') {
              sinkReadyRef.current = false;
              gain.gain.value = 0;
              cleanupGraph();
              setSinkRoutingFailed(true);
              setSinkError(
                err instanceof Error ? err.message : 'Unable to switch audio output device.'
              );
              setAutoplayBlocked(false);
              return;
            }
          }
        }

        if (cancelled) {
          cleanupGraph();
          return;
        }

        setSinkRoutingFailed(false);
        setSinkError(null);
        sinkReadyRef.current = true;

        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
          if (cancelled) {
            cleanupGraph();
            return;
          }
        }

        setAutoplayBlocked(ctx.state === 'suspended');

        const currentMuted = outputMutedRef.current;
        const currentVolume = outputVolumeRef.current;
        gain.gain.setTargetAtTime(
          currentMuted ? 0 : currentVolume,
          ctx.currentTime,
          0.01
        );
        attachNoiseGate(ctx, src, gain, () => cancelled);
        return;
      }

      // Fallback path: browsers without AudioContext.setSinkId use <audio>.setSinkId()
      if (!audioEl) return;
      const sinkRes = await applyOutputSinkId(audioEl, targetSinkId);
      if (cancelled) return;

      if (!sinkRes.ok) {
        if (targetSinkId !== 'default') {
          sinkReadyRef.current = false;
          audioEl.muted = true;
          audioEl.volume = 0;
          audioEl.pause();
          audioEl.srcObject = null;
          setSinkRoutingFailed(true);
          setSinkError(sinkRes.error || null);
          setAutoplayBlocked(false);
          return;
        }
        setSinkRoutingFailed(false);
        setSinkError(null);
      } else {
        setSinkRoutingFailed(false);
        setSinkError(null);
      }

      let playbackStream: MediaStream = activePlaybackStream;
      if (needsGainBoost) {
        try {
          const ctx = new AudioContext();
          const src = ctx.createMediaStreamSource(activePlaybackStream);
          const gain = ctx.createGain();
          gain.gain.value = 0;
          const dest = ctx.createMediaStreamDestination();
          src.connect(gain);
          gain.connect(dest);

          gainCtxRef.current = ctx;
          gainSourceRef.current = src;
          gainNodeRef.current = gain;
          gainDestRef.current = dest;

          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => {});
          }
          if (cancelled) return;
          playbackStream = dest.stream;
        } catch {
          playbackStream = activePlaybackStream;
        }
      }

      audioEl.muted = true;
      audioEl.volume = 0;
      audioEl.srcObject = playbackStream;

      sinkReadyRef.current = true;

      const currentMuted = outputMutedRef.current;
      const currentVolume = outputVolumeRef.current;
      if (gainNodeRef.current && gainCtxRef.current) {
        gainNodeRef.current.gain.setTargetAtTime(
          currentMuted ? 0 : currentVolume,
          gainCtxRef.current.currentTime,
          0.01
        );
        audioEl.volume = currentMuted ? 0 : 1;
      } else {
        audioEl.volume = currentMuted ? 0 : Math.min(1, currentVolume);
      }
      audioEl.muted = currentMuted;

      try {
        await audioEl.play();
        if (!cancelled) setAutoplayBlocked(false);
      } catch {
        if (!cancelled) setAutoplayBlocked(true);
      }
    };

    void wirePlayback();

    return () => {
      cancelled = true;
      sinkReadyRef.current = false;
      cleanupGraph();
    };
    // outputVolume, outputMuted, and selectedSinkId are synced via dedicated effects below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePlaybackStream, session?.sessionId, graphNeedsRebuild, sinkCompat.supported, audioCtxSinkSupported]);

  // Keep output sinkId synchronized whenever selectedSinkId, remoteStream, or active session changes
  useEffect(() => {
    if (isSwitchingSinkRef.current) return;
    if (!sinkCompat.supported) return;

    const targetSinkId = selectedSinkId || 'default';
    const normalizedTarget = normalizeSinkId(targetSinkId);

    if (audioCtxSinkSupported) {
      const ctx = gainCtxRef.current as SinkCapableAudioContext | null;
      if (!ctx || typeof ctx.setSinkId !== 'function') return;
      if (readAudioContextSinkId(ctx) === normalizedTarget) return;

      let cancelled = false;
      sinkReadyRef.current = false;
      if (gainNodeRef.current) {
        gainNodeRef.current.gain.setValueAtTime(0, ctx.currentTime);
      }

      void ctx
        .setSinkId(normalizedTarget)
        .then(async () => {
          if (cancelled || isSwitchingSinkRef.current || gainCtxRef.current !== ctx) return;
          setSinkRoutingFailed(false);
          setSinkError(null);
          sinkReadyRef.current = true;
          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => {});
            if (cancelled || gainCtxRef.current !== ctx) return;
          }
          setAutoplayBlocked(ctx.state === 'suspended');
          if (gainNodeRef.current) {
            const currentMuted = outputMutedRef.current;
            const currentVolume = outputVolumeRef.current;
            gainNodeRef.current.gain.setTargetAtTime(
              currentMuted ? 0 : currentVolume,
              ctx.currentTime,
              0.01
            );
          }
        })
        .catch((err) => {
          if (cancelled || isSwitchingSinkRef.current || gainCtxRef.current !== ctx) return;
          if (targetSinkId !== 'default') {
            sinkReadyRef.current = false;
            if (gainNodeRef.current) {
              gainNodeRef.current.gain.setValueAtTime(0, ctx.currentTime);
            }
            setSinkRoutingFailed(true);
            setSinkError(
              err instanceof Error ? err.message : 'Unable to switch audio output device.'
            );
            setAutoplayBlocked(false);
          }
        });

      return () => {
        cancelled = true;
      };
    }

    const audioEl = audioElRef.current;
    if (!audioEl) return;
    if (getCurrentAudioSinkId(audioEl) === normalizedTarget) return;

    let cancelled = false;
    sinkReadyRef.current = false;
    audioEl.muted = true;
    audioEl.volume = 0;

    void applyOutputSinkId(audioEl, targetSinkId).then(async (res) => {
      if (cancelled || isSwitchingSinkRef.current) return;
      if (!res.ok) {
        if (targetSinkId !== 'default') {
          sinkReadyRef.current = false;
          if (gainNodeRef.current && gainCtxRef.current) {
            gainNodeRef.current.gain.setTargetAtTime(0, gainCtxRef.current.currentTime, 0.01);
          }
          audioEl.muted = true;
          audioEl.volume = 0;
          audioEl.pause();
          setSinkRoutingFailed(true);
          setSinkError(res.error || null);
          setAutoplayBlocked(false);
        }
        return;
      }

      setSinkRoutingFailed(false);
      setSinkError(null);
      if (audioEl.srcObject) {
        sinkReadyRef.current = true;
        const currentMuted = outputMutedRef.current;
        const currentVolume = outputVolumeRef.current;
        if (gainNodeRef.current && gainCtxRef.current) {
          gainNodeRef.current.gain.setTargetAtTime(
            currentMuted ? 0 : currentVolume,
            gainCtxRef.current.currentTime,
            0.01
          );
          audioEl.volume = currentMuted ? 0 : 1;
        } else {
          audioEl.volume = currentMuted ? 0 : Math.min(1, currentVolume);
        }
        audioEl.muted = currentMuted;

        if (activePlaybackStream && audioEl.paused) {
          try {
            await audioEl.play();
            if (!cancelled) setAutoplayBlocked(false);
          } catch {
            if (!cancelled) setAutoplayBlocked(true);
          }
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    selectedSinkId,
    remoteStream,
    activePlaybackStream,
    session?.sessionId,
    sinkCompat.supported,
    audioCtxSinkSupported,
  ]);

  // Smooth volume / mute updates without rebuilding audio graph
  useEffect(() => {
    const audioEl = audioElRef.current;
    const sinkNotReady = !sinkReadyRef.current;
    const effectiveMuted = outputMuted || sinkRoutingBlocked || sinkNotReady;
    if (gainNodeRef.current && gainCtxRef.current) {
      gainNodeRef.current.gain.setTargetAtTime(
        effectiveMuted ? 0 : outputVolume,
        gainCtxRef.current.currentTime,
        0.02
      );
      if (!effectiveMuted && gainCtxRef.current.state === 'suspended') {
        void gainCtxRef.current.resume().catch(() => {});
      }
    }
    if (audioEl) {
      if (audioCtxSinkSupported) {
        audioEl.muted = true;
        audioEl.volume = 0;
      } else {
        audioEl.muted = effectiveMuted;
        if (sinkNotReady || effectiveMuted) {
          audioEl.volume = 0;
        } else if (!gainNodeRef.current) {
          audioEl.volume = Math.min(1, outputVolume);
        } else {
          audioEl.volume = 1;
        }
      }
    }
  }, [outputMuted, outputVolume, sinkRoutingBlocked, audioCtxSinkSupported]);

  // Switch output sink dynamically via AudioContext.setSinkId (or <audio>.setSinkId fallback)
  const handleSelectSink = async (sinkId: string) => {
    isSwitchingSinkRef.current = true;
    userSelectedSinkRef.current = true;
    selectedSinkIdRef.current = sinkId;
    setSelectedSinkId(sinkId);
    setAutoCableNotice(false);
    setSinkRoutingFailed(false);
    setSinkError(null);
    sinkReadyRef.current = false;

    const audioEl = audioElRef.current;
    if (audioEl) {
      audioEl.muted = true;
      audioEl.volume = 0;
      if (audioCtxSinkSupported) {
        audioEl.pause();
        audioEl.srcObject = null;
      }
    }

    try {
      if (!sinkCompat.supported) {
        return;
      }

      const normalizedTarget = normalizeSinkId(sinkId);

      if (audioCtxSinkSupported) {
        const currentCtx = gainCtxRef.current as SinkCapableAudioContext | null;
        if (!currentCtx) {
          return;
        }

        if (gainNodeRef.current) {
          gainNodeRef.current.gain.setValueAtTime(0, currentCtx.currentTime);
        }

        let targetCtx: SinkCapableAudioContext = currentCtx;
        let recreatedGraph: {
          ctx: SinkCapableAudioContext;
          src: MediaStreamAudioSourceNode;
          gain: GainNode;
        } | null = null;
        try {
          if (typeof currentCtx.setSinkId === 'function') {
            await currentCtx.setSinkId(normalizedTarget);
          } else {
            throw new Error('AudioContext.setSinkId is unavailable.');
          }
        } catch (firstErr) {
          // Recreate AudioContext with the new sinkId as a fallback when live switching rejects
          if (!activePlaybackStream) {
            if (sinkId !== 'default') {
              setSinkRoutingFailed(true);
              setSinkError(
                firstErr instanceof Error
                  ? firstErr.message
                  : 'Unable to switch audio output device.'
              );
              setAutoplayBlocked(false);
            }
            return;
          }

          try {
            if (gateNodeRef.current) {
              disposeNoiseGateNode(gateNodeRef.current);
              gateNodeRef.current = null;
            }
            if (gainSourceRef.current) {
              try {
                gainSourceRef.current.disconnect();
              } catch {
                // ignore
              }
              gainSourceRef.current = null;
            }
            if (gainNodeRef.current) {
              try {
                gainNodeRef.current.disconnect();
              } catch {
                // ignore
              }
              gainNodeRef.current = null;
            }
            void currentCtx.close().catch(() => {});

            targetCtx = new (AudioContext as unknown as new (
              options?: AudioContextOptions & { sinkId?: string }
            ) => SinkCapableAudioContext)({ sinkId: normalizedTarget });
            const src = targetCtx.createMediaStreamSource(activePlaybackStream);
            const gain = targetCtx.createGain();
            gain.gain.value = 0;
            src.connect(gain);
            gain.connect(targetCtx.destination);
            gainCtxRef.current = targetCtx;
            gainSourceRef.current = src;
            gainNodeRef.current = gain;
            gainDestRef.current = null;
            recreatedGraph = { ctx: targetCtx, src, gain };

            if (typeof targetCtx.setSinkId === 'function') {
              await targetCtx.setSinkId(normalizedTarget);
            }
          } catch (recreateErr) {
            if (sinkId !== 'default') {
              setSinkRoutingFailed(true);
              setSinkError(
                recreateErr instanceof Error
                  ? recreateErr.message
                  : 'Unable to switch audio output device.'
              );
              setAutoplayBlocked(false);
              return;
            }
          }
        }

        setSinkRoutingFailed(false);
        setSinkError(null);
        sinkReadyRef.current = true;
        if (targetCtx.state === 'suspended') {
          await targetCtx.resume().catch(() => {});
        }
        setAutoplayBlocked(targetCtx.state === 'suspended');
        if (gainNodeRef.current) {
          const currentMuted = outputMutedRef.current;
          const currentVolume = outputVolumeRef.current;
          gainNodeRef.current.gain.setTargetAtTime(
            currentMuted ? 0 : currentVolume,
            targetCtx.currentTime,
            0.01
          );
        }
        if (recreatedGraph) {
          const graph = recreatedGraph;
          attachNoiseGate(graph.ctx, graph.src, graph.gain, () => gainCtxRef.current !== graph.ctx);
        }
        return;
      }

      if (!audioEl) return;

      const prevStream = audioEl.srcObject ?? gainDestRef.current?.stream ?? activePlaybackStream;
      audioEl.pause();

      if (sinkId !== 'default') {
        audioEl.srcObject = null;
        const res = await applyOutputSinkId(audioEl, sinkId);
        if (!res.ok) {
          if (gainNodeRef.current && gainCtxRef.current) {
            gainNodeRef.current.gain.setTargetAtTime(0, gainCtxRef.current.currentTime, 0.01);
          }
          audioEl.muted = true;
          audioEl.volume = 0;
          audioEl.pause();
          setSinkRoutingFailed(true);
          setSinkError(res.error || null);
          setAutoplayBlocked(false);
          return;
        }
        if (prevStream) {
          audioEl.srcObject = prevStream;
        }
        sinkReadyRef.current = Boolean(prevStream);
      } else {
        await applyOutputSinkId(audioEl, sinkId);
        sinkReadyRef.current = Boolean(audioEl.srcObject);
      }

      setSinkRoutingFailed(false);
      setSinkError(null);
      const currentMuted = outputMutedRef.current;
      const currentVolume = outputVolumeRef.current;
      if (gainNodeRef.current && gainCtxRef.current) {
        gainNodeRef.current.gain.setTargetAtTime(
          currentMuted ? 0 : currentVolume,
          gainCtxRef.current.currentTime,
          0.01
        );
        audioEl.volume = currentMuted ? 0 : 1;
      } else {
        audioEl.volume = currentMuted ? 0 : Math.min(1, currentVolume);
      }
      audioEl.muted = currentMuted;
      if (activePlaybackStream && audioEl.srcObject && audioEl.paused) {
        try {
          await audioEl.play();
          setAutoplayBlocked(false);
        } catch {
          setAutoplayBlocked(true);
        }
      }
    } finally {
      isSwitchingSinkRef.current = false;
    }
  };

  // Manual autoplay resume if browser blocked automatic playback
  const handleResumePlayback = async () => {
    if (sinkRoutingBlocked) return;
    try {
      const targetSinkId = selectedSinkIdRef.current || 'default';
      if (audioCtxSinkSupported) {
        const ctx = gainCtxRef.current as SinkCapableAudioContext | null;
        if (ctx) {
          sinkReadyRef.current = false;
          if (gainNodeRef.current) {
            gainNodeRef.current.gain.setValueAtTime(0, ctx.currentTime);
          }
          if (typeof ctx.setSinkId === 'function') {
            try {
              await ctx.setSinkId(normalizeSinkId(targetSinkId));
            } catch (err) {
              if (targetSinkId !== 'default') {
                setSinkRoutingFailed(true);
                setSinkError(
                  err instanceof Error ? err.message : 'Unable to switch audio output device.'
                );
                return;
              }
            }
          }
          sinkReadyRef.current = true;
          if (ctx.state === 'suspended') {
            await ctx.resume();
          }
          if (gainNodeRef.current) {
            const currentMuted = outputMutedRef.current;
            const currentVolume = outputVolumeRef.current;
            gainNodeRef.current.gain.setTargetAtTime(
              currentMuted ? 0 : currentVolume,
              ctx.currentTime,
              0.01
            );
          }
        }
        setAutoplayBlocked(false);
        return;
      }

      if (gainCtxRef.current?.state === 'suspended') {
        await gainCtxRef.current.resume();
      }
      if (audioElRef.current) {
        const audioEl = audioElRef.current;
        sinkReadyRef.current = false;
        audioEl.muted = true;
        audioEl.volume = 0;
        const res = await applyOutputSinkId(audioEl, targetSinkId);
        if (!res.ok && targetSinkId !== 'default') {
          setSinkRoutingFailed(true);
          setSinkError(res.error || null);
          return;
        }
        sinkReadyRef.current = Boolean(audioEl.srcObject);
        const currentMuted = outputMutedRef.current;
        const currentVolume = outputVolumeRef.current;
        if (gainNodeRef.current && gainCtxRef.current) {
          gainNodeRef.current.gain.setTargetAtTime(
            currentMuted ? 0 : currentVolume,
            gainCtxRef.current.currentTime,
            0.01
          );
          audioEl.volume = currentMuted ? 0 : 1;
        } else {
          audioEl.volume = currentMuted ? 0 : Math.min(1, currentVolume);
        }
        audioEl.muted = currentMuted;
        await audioEl.play();
      }
      setAutoplayBlocked(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Browser blocked audio playback.'
      );
    }
  };

  const closePeerConnection = useCallback(() => {
    iceQueueRef.current = [];
    statsMonitorRef.current.reset();
    if (pcRef.current) {
      try {
        pcRef.current.ontrack = null;
        pcRef.current.onicecandidate = null;
        pcRef.current.oniceconnectionstatechange = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // ignore
      }
      pcRef.current = null;
    }
    setRemoteStream(null);
    setMetrics(EMPTY_METRICS);
    setConnectedSince(null);
    setElapsedSec(0);
    setMobileMuted(false);
    setMobileIsTestTone(false);
    setMobileAppliedConstraints(null);
  }, []);

  const createOfferForMobile = useCallback(async () => {
    const signaling = signalingRef.current;
    if (!signaling || !signaling.isOpen()) return;

    closePeerConnection();
    setLifecycle('connecting');
    setStatusMessage('Negotiating WebRTC audio stream…');
    setErrorMsg(null);

    const servers = iceConfigRef.current?.iceServers ?? [
      { urls: 'stun:stun.l.google.com:19302' },
    ];
    const pc = new RTCPeerConnection({ iceServers: servers });
    pcRef.current = pc;

    // Receive-only audio transceiver for mobile mic
    pc.addTransceiver('audio', { direction: 'recvonly' });

    pc.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      setRemoteStream(stream);
      event.track.onunmute = () => {
        setRemoteStream(new MediaStream([event.track]));
      };
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        signalingRef.current?.send({
          type: 'webrtc:ice-candidate',
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (pcRef.current !== pc) return;
      if (
        pc.iceConnectionState === 'connected' ||
        pc.iceConnectionState === 'completed'
      ) {
        webrtcRetryCountRef.current = 0;
        setLifecycle('connected');
        setStatusMessage('Live audio connected');
        setConnectedSince((prev) => prev ?? Date.now());
      } else if (pc.iceConnectionState === 'failed') {
        if (webrtcRetryCountRef.current < MAX_WEBRTC_RETRIES) {
          webrtcRetryCountRef.current += 1;
          setLifecycle('reconnecting');
          setStatusMessage(
            `ICE connection failed, retrying (${webrtcRetryCountRef.current}/${MAX_WEBRTC_RETRIES})…`
          );
          window.setTimeout(() => {
            if (signalingRef.current?.isOpen()) {
              void createOfferForMobile();
            }
          }, 1200);
        } else {
          setLifecycle('error');
          setErrorMsg(
            iceConfigRef.current?.turnConfigured
              ? 'WebRTC audio path failed. Verify both devices have internet access and retry.'
              : 'WebRTC direct connection failed. Connect both devices to the same Wi-Fi network, or configure a TURN server.'
          );
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (pcRef.current !== pc) return;
      switch (pc.connectionState) {
        case 'connected':
          webrtcRetryCountRef.current = 0;
          setLifecycle('connected');
          setStatusMessage('Live audio connected');
          setConnectedSince((prev) => prev ?? Date.now());
          // Push current audio processing settings to mobile on connect
          signalingRef.current?.send({
            type: 'peer:audio-settings',
            settings: processingRef.current,
          });
          break;
        case 'connecting':
          setLifecycle('connecting');
          setStatusMessage('Establishing direct peer connection…');
          break;
        case 'disconnected':
          setLifecycle('reconnecting');
          setStatusMessage('Connection interrupted, attempting recovery…');
          break;
        case 'failed':
          if (webrtcRetryCountRef.current < MAX_WEBRTC_RETRIES) {
            webrtcRetryCountRef.current += 1;
            setLifecycle('reconnecting');
            setStatusMessage(
              `Connection failed, retrying (${webrtcRetryCountRef.current}/${MAX_WEBRTC_RETRIES})…`
            );
            window.setTimeout(() => {
              if (signalingRef.current?.isOpen()) {
                void createOfferForMobile();
              }
            }, 1200);
          } else {
            setLifecycle('error');
            setErrorMsg(
              iceConfigRef.current?.turnConfigured
                ? 'WebRTC connection failed. Verify both devices have internet access and try reconnecting.'
                : 'WebRTC direct connection failed. Make sure both devices are on the same Wi-Fi network, or configure a TURN server for restricted networks.'
            );
          }
          break;
        case 'closed':
          break;
      }
    };

    try {
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: false,
      });
      const tunedSdp = preferOpusInSdp(
        offer.sdp || '',
        processingRef.current.preferOpusLowLatency
      );
      await pc.setLocalDescription({ type: offer.type, sdp: tunedSdp });
      signalingRef.current?.send({
        type: 'webrtc:offer',
        sdp: { type: offer.type, sdp: tunedSdp },
      });
    } catch (err) {
      setLifecycle('error');
      setErrorMsg(
        err instanceof Error ? `Failed to create WebRTC offer: ${err.message}` : 'Offer failed.'
      );
    }
  }, [closePeerConnection]);

  const flushQueuedIceCandidates = useCallback(async (pc: RTCPeerConnection) => {
    while (iceQueueRef.current.length > 0) {
      const next = iceQueueRef.current.shift();
      if (!next) continue;
      try {
        await pc.addIceCandidate(new RTCIceCandidate(next));
      } catch {
        // Ignore stale candidates
      }
    }
  }, []);

  const handleSignalingMessage = useCallback(
    async (msg: SignalingMessage) => {
      switch (msg.type) {
        case 'session:state':
          if (msg.mobileConnected) {
            if (msg.mobileDevice) setMobileDevice(msg.mobileDevice);
            setLifecycle((prev) => (prev === 'connected' ? prev : 'peer_joined'));
            setStatusMessage('Phone connected — waiting for microphone stream');
          } else {
            closePeerConnection();
            setMobileDevice(null);
            setLifecycle('waiting');
            setStatusMessage('Waiting for phone to scan QR code');
          }
          break;
        case 'peer:joined':
          if (msg.role === 'mobile') {
            webrtcRetryCountRef.current = 0;
            if (msg.device) setMobileDevice(msg.device);
            setLifecycle('peer_joined');
            setStatusMessage('Phone joined session — tap Activate on phone to stream');
          }
          break;
        case 'peer:device-info':
          setMobileDevice(msg.device);
          setMobileIsTestTone(Boolean(msg.device.isSimulated));
          break;
        case 'peer:left':
          if (msg.role === 'mobile') {
            closePeerConnection();
            setMobileDevice(null);
            setLifecycle('waiting');
            setStatusMessage(msg.reason || 'Phone disconnected — ready for reconnect');
          }
          break;
        case 'webrtc:request-offer':
          webrtcRetryCountRef.current = 0;
          await createOfferForMobile();
          break;
        case 'webrtc:answer': {
          const pc = pcRef.current;
          if (!pc) return;
          try {
            if (pc.signalingState === 'have-local-offer') {
              await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
              await flushQueuedIceCandidates(pc);
            }
          } catch (err) {
            setErrorMsg(
              err instanceof Error ? `SDP answer error: ${err.message}` : 'SDP answer failed.'
            );
          }
          break;
        }
        case 'webrtc:ice-candidate': {
          const pc = pcRef.current;
          if (!pc || !pc.remoteDescription) {
            iceQueueRef.current.push(msg.candidate);
            return;
          }
          try {
            await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
          } catch {
            // Ignore late/invalid candidates
          }
          break;
        }
        case 'peer:audio-state':
          setMobileMuted(msg.muted);
          if (typeof msg.isTestTone === 'boolean') setMobileIsTestTone(msg.isTestTone);
          if (msg.constraints) setMobileAppliedConstraints(msg.constraints);
          if (typeof msg.inputGainSupported === 'boolean') {
            setMobileInputGainSupported(msg.inputGainSupported);
          }
          break;
        case 'session:expired':
          closePeerConnection();
          signalingRef.current?.close();
          signalingRef.current = null;
          setLifecycle('expired');
          setStatusMessage('Session expired');
          setErrorMsg('This session has expired. Start a new session to get a fresh QR code.');
          break;
        case 'session:ended':
          closePeerConnection();
          signalingRef.current?.close();
          signalingRef.current = null;
          setLifecycle('ended');
          setStatusMessage(msg.reason || 'Session ended');
          break;
        case 'error':
          setErrorMsg(msg.message);
          break;
      }
    },
    [closePeerConnection, createOfferForMobile, flushQueuedIceCandidates]
  );

  const connectDesktopSignaling = useCallback(
    (activeSession: MicSessionResponse) => {
      signalingRef.current?.close();
      const client = new SignalingClient({
        sessionId: activeSession.sessionId,
        role: 'desktop',
        token: activeSession.desktopToken,
        secret: activeSession.mobileToken,
        onMessage: (msg) => {
          void handleSignalingMessage(msg);
        },
        onStatusChange: (status, detail) => {
          setSignalingStatus(status);
          if (status === 'error' && detail) {
            setErrorMsg(detail);
          }
        },
      });
      signalingRef.current = client;
      client.connect();
    },
    [handleSignalingMessage]
  );

  // Start a fresh session
  const handleStartSession = useCallback(async () => {
    setBusy(true);
    setErrorMsg(null);
    closePeerConnection();
    try {
      const created = await createSession(ttlMinutes);
      setSession(created);
      setMobileDevice(null);
      setLifecycle('waiting');
      setStatusMessage('Waiting for phone to scan QR code');
      connectDesktopSignaling(created);
      setActiveTab('session');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create session.');
    } finally {
      setBusy(false);
    }
  }, [closePeerConnection, connectDesktopSignaling, ttlMinutes]);

  // Auto-start session & QR code once when launched from Desktop shortcut (?autoStart=1)
  useEffect(() => {
    if (typeof window === 'undefined' || autoStartTriggeredRef.current) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('autoStart') !== '1') return;
    autoStartTriggeredRef.current = true;
    url.searchParams.delete('autoStart');
    const cleanUrl = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState({}, '', cleanUrl);
    void handleStartSession();
  }, [handleStartSession]);

  // Regenerate token/QR
  const handleRegenerateSession = async () => {
    if (!session) return;
    setBusy(true);
    setErrorMsg(null);
    closePeerConnection();
    signalingRef.current?.close();
    signalingRef.current = null;
    try {
      const updated = await regenerateSession(
        session.sessionId,
        session.desktopToken,
        ttlMinutes
      );
      setSession(updated);
      setMobileDevice(null);
      setLifecycle('waiting');
      setStatusMessage('QR link rotated — scan the new code to reconnect');
      connectDesktopSignaling(updated);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not regenerate session.');
    } finally {
      setBusy(false);
    }
  };

  // Kick connected phone without ending session
  const handleDisconnectPhone = async () => {
    if (!session) return;
    closePeerConnection();
    setMobileDevice(null);
    try {
      await kickMobilePeer(session.sessionId, session.desktopToken);
      setLifecycle('waiting');
      setStatusMessage('Phone disconnected — waiting for next connection');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not disconnect phone.');
    }
  };

  // End entire session
  const handleEndSession = async () => {
    const active = session;
    closePeerConnection();
    signalingRef.current?.close();
    signalingRef.current = null;
    setSession(null);
    setMobileDevice(null);
    setLifecycle('idle');
    setStatusMessage('');
    setErrorMsg(null);
    if (active) {
      await deleteSession(active.sessionId, active.desktopToken);
    }
  };

  // Warn before accidentally refreshing or closing the tab during an active session
  const hasActiveSession =
    Boolean(session) &&
    (lifecycle === 'waiting' ||
      lifecycle === 'peer_joined' ||
      lifecycle === 'connecting' ||
      lifecycle === 'connected' ||
      lifecycle === 'reconnecting');

  useEffect(() => {
    if (!hasActiveSession) return undefined;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [hasActiveSession]);

  // Push remote audio processing change to mobile mic
  const updateProcessing = (patch: Partial<AudioProcessingSettings>) => {
    setProcessing((prev) => {
      const next = { ...prev, ...patch };
      signalingRef.current?.send({
        type: 'peer:audio-settings',
        settings: next,
      });
      return next;
    });
  };

  // Copy link
  const handleCopyLink = async () => {
    if (!connectUrl) return;
    try {
      await navigator.clipboard.writeText(connectUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setErrorMsg('Clipboard access denied. Select and copy the connection URL manually.');
    }
  };

  // Play or stop a simple output test sound
  const handleToggleSyntheticTest = () => {
    if (testRunning) {
      testHandleRef.current?.stop();
      testHandleRef.current = null;
      setTestStream(null);
      setTestRunning(false);
      return;
    }
    const handle = createSyntheticTestStream('chime');
    testHandleRef.current = handle;
    setTestStream(handle.stream);
    setTestRunning(true);
  };

  // Clean up on unmount
  useEffect(() => {
    return () => {
      testHandleRef.current?.stop();
      signalingRef.current?.close();
      pcRef.current?.close();
    };
  }, []);

  // Poll real WebRTC stats while connected
  useEffect(() => {
    if (lifecycle !== 'connected') return;
    const timer = window.setInterval(() => {
      const pc = pcRef.current;
      if (!pc) return;
      void statsMonitorRef.current
        .sample(pc, 'inbound')
        .then((snap) => setMetrics(snap))
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lifecycle]);

  // Live duration & expiration countdown timers
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (connectedSince) {
        setElapsedSec((Date.now() - connectedSince) / 1000);
      }
      if (session?.expiresAt) {
        setCountdownText(formatCountdown(session.expiresAt));
      } else {
        setCountdownText('—');
      }
    }, 1000);
    if (session?.expiresAt) {
      setCountdownText(formatCountdown(session.expiresAt));
    }
    return () => window.clearInterval(timer);
  }, [connectedSince, session?.expiresAt]);

  const statusDescriptor = useMemo(() => {
    switch (lifecycle) {
      case 'connected':
        return {
          label: mobileIsTestTone ? t.statusConnectedTest : t.statusConnected,
          color: 'text-[#15803D] dark:text-[#22C55E]',
          dot: 'bg-[#16A34A] dark:bg-[#22C55E]',
          live: true,
        };
      case 'connecting':
      case 'reconnecting':
      case 'peer_joined':
        return {
          label:
            lifecycle === 'reconnecting'
              ? t.statusReconnecting
              : lifecycle === 'peer_joined'
                ? t.statusJoined
                : t.statusConnecting,
          color: 'text-[#B45309] dark:text-[#D97706]',
          dot: 'bg-[#D97706]',
          live: true,
        };
      case 'waiting':
        return {
          label: t.statusWaiting,
          color: 'text-[#171B1E] dark:text-[#E2E8F0]',
          dot: 'bg-[#64748B]',
          live: false,
        };
      case 'expired':
        return {
          label: t.statusExpired,
          color: 'text-[#B45309] dark:text-[#D97706]',
          dot: 'bg-[#D97706]',
          live: false,
        };
      case 'error':
        return {
          label: t.statusError,
          color: 'text-[#B91C1C] dark:text-[#EF4444]',
          dot: 'bg-[#DC2626] dark:bg-[#EF4444]',
          live: false,
        };
      default:
        return {
          label: t.statusIdle,
          color: 'text-[#525B63] dark:text-[#94A3B8]',
          dot: 'bg-[#94A3B8] dark:bg-[#475569]',
          live: false,
        };
    }
  }, [lifecycle, mobileIsTestTone, t]);

  return (
    <div className="min-h-screen bg-[#F7F5F0] text-[#171B1E] dark:bg-[#0A0B0C] dark:text-[#F1F5F9] flex flex-col">
      {/* Hidden real playback element bound to HTMLMediaElement.setSinkId() */}
      <audio ref={audioElRef} playsInline className="hidden" />
      {/* Muted keep-alive element so Chromium continuously decodes remote WebRTC audio for AnalyserNode */}
      <audio ref={remoteKeepAliveRef} autoPlay playsInline muted className="hidden" />

      {/* Clean Top Bar */}
      <header className="sticky top-0 z-30 bg-[#F7F5F0]/95 dark:bg-[#0A0B0C]/95 backdrop-blur-sm border-b border-[#E5E2DA] dark:border-[#1E2226]">
        <div className="w-full px-6 lg:px-10 h-14 flex items-center justify-between gap-4 md:grid md:grid-cols-[1fr_auto_1fr]">
          <a
            href="/desktop"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('session');
            }}
            className="whitespace-nowrap shrink-0 justify-self-start"
          >
            <MicLinkLogo />
          </a>

          <nav
            aria-label="Primary"
            className="hidden md:flex items-center justify-center gap-7 text-sm font-medium justify-self-center"
          >
            {[
              { id: 'session', label: t.sessionTab },
              { id: 'guide', label: t.vbSetupTab },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id as DesktopTab)}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                  activeTab === item.id
                    ? 'text-[#171B1E] border-[#16A34A] dark:text-[#F1F5F9] dark:border-[#22C55E]'
                    : 'text-[#525B63] border-transparent hover:text-[#171B1E] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                }`}
              >
                {item.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="py-1 whitespace-nowrap shrink-0 text-[#525B63] hover:text-[#171B1E] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] border-b-2 border-transparent transition-colors cursor-pointer"
            >
              {t.settings}
            </button>
          </nav>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0 justify-self-end">
            <button
              type="button"
              onClick={toggleLang}
              aria-label={t.langToggleAria}
              className="h-9 px-3 rounded-lg border border-[#E5E2DA] bg-white text-[#171B1E] hover:bg-[#ECE8DF] dark:border-[#2A3036] dark:bg-[#121416] dark:text-[#E2E8F0] dark:hover:bg-[#181B1F] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {t.langToggle}
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? t.lightModeAria : t.darkModeAria}
              className="w-9 h-9 rounded-lg border border-[#E5E2DA] bg-white text-[#525B63] hover:text-[#171B1E] hover:bg-[#ECE8DF] dark:border-[#2A3036] dark:bg-[#121416] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] dark:hover:bg-[#181B1F] flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            {session ? (
              <button
                type="button"
                onClick={handleEndSession}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-white text-[#171B1E] border border-[#E5E2DA] hover:border-[#DC2626]/60 hover:text-[#B91C1C] dark:bg-[#181B1F] dark:text-[#F1F5F9] dark:border-[#2A3036] dark:hover:border-[#EF4444]/60 dark:hover:text-[#FCA5A5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {t.endSession}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartSession}
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#16A34A] text-white hover:bg-[#15803D] dark:bg-[#22C55E] dark:text-[#05140A] dark:hover:bg-[#16A34A] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                {busy ? t.starting : t.startSession}
              </button>
            )}
          </div>
        </div>

        {/* Compact mobile/tablet tab strip */}
        <div className="md:hidden border-t border-[#E5E2DA] dark:border-[#1E2226] px-6 lg:px-10 flex items-center gap-4 overflow-x-auto h-11 text-xs font-medium">
          {[
            { id: 'session', label: t.sessionTab },
            { id: 'guide', label: t.vbSetupTab },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id as DesktopTab)}
              className={`whitespace-nowrap shrink-0 py-1 ${
                activeTab === item.id
                  ? 'text-[#15803D] dark:text-[#22C55E]'
                  : 'text-[#525B63] dark:text-[#94A3B8]'
              }`}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="whitespace-nowrap shrink-0 py-1 text-[#525B63] dark:text-[#94A3B8] ms-auto"
          >
            {t.settings}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full px-6 lg:px-10 pt-5 pb-2 space-y-5">
        {/* Global error / autoplay alerts */}
        {errorMsg && (
          <div
            role="alert"
            className="flex items-start justify-between gap-4 px-4 py-3 rounded-lg bg-[#FEE2E2] border border-[#FECACA] text-[#991B1B] dark:bg-[#1F1213] dark:border-[#7F1D1D] text-xs dark:text-[#FCA5A5]"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-[#DC2626] dark:text-[#EF4444] shrink-0 mt-0.5" />
              <span className="leading-relaxed">{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-[#991B1B] hover:text-[#7F1D1D] dark:text-[#FCA5A5] dark:hover:text-white underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              {t.dismiss}
            </button>
          </div>
        )}

        {autoCableNeedsLabels && activeTab === 'session' && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-lg bg-[#DCFCE7]/70 border border-[#16A34A]/35 text-[#171B1E] dark:bg-[#22C55E]/10 dark:border-[#22C55E]/35 text-xs dark:text-[#E2E8F0]">
            <span className="font-medium">{t.autoCableUnlockText}</span>
            <button
              type="button"
              onClick={() => void handleUnlockLabelsForAutoCable()}
              disabled={unlockingLabels}
              className="px-4 py-1.5 rounded-md bg-[#16A34A] hover:bg-[#15803D] text-white dark:bg-[#22C55E] dark:hover:bg-[#16A34A] dark:text-[#05140A] font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {t.autoCableUnlockBtn}
            </button>
          </div>
        )}

        {sinkRoutingBlocked && activeTab === 'session' && (
          <div
            role="alert"
            className="flex items-start gap-2.5 px-4 py-3 rounded-lg bg-[#FEF3C7] border border-[#F59E0B]/60 text-[#92400E] dark:bg-[#1D170C] dark:border-[#92400E] text-xs dark:text-[#FCD34D]"
          >
            <AlertTriangle className="w-4 h-4 text-[#B45309] dark:text-[#D97706] shrink-0 mt-0.5" />
            <span className="font-medium leading-relaxed">
              {!sinkCompat.supported ? t.sinkUnsupportedLeakGuard : t.sinkFailedLeakGuard}
            </span>
          </div>
        )}

        {autoplayBlocked && !sinkRoutingBlocked && (
          <div className="flex items-center justify-between gap-4 px-4 py-3 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] text-[#92400E] dark:bg-[#1D170C] dark:border-[#92400E] text-xs dark:text-[#FCD34D]">
            <span>{t.enablePlaybackBanner}</span>
            <button
              type="button"
              onClick={handleResumePlayback}
              className="px-4 py-1.5 rounded-md bg-[#D97706] text-white dark:text-[#0A0B0C] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              {t.enablePlaybackBtn}
            </button>
          </div>
        )}

        {/* Active session live status bar */}
        {activeTab === 'session' && (
          <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-[#E5E2DA] dark:border-[#1E2226] text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className={`inline-flex items-center gap-2 font-medium ${statusDescriptor.color}`}>
                <span
                  className={`w-2 h-2 rounded-full ${statusDescriptor.dot} ${
                    statusDescriptor.live ? 'animate-pulse' : ''
                  }`}
                />
                {statusDescriptor.label}
              </span>
              {signalingStatus === 'reconnecting' && (
                <>
                  <span className="text-[#C8C3B7] dark:text-[#334155]" aria-hidden="true">·</span>
                  <span className="text-[#B45309] dark:text-[#D97706]">{t.reconnecting}</span>
                </>
              )}
            </div>
            {session && (
              <div className="flex items-center gap-4 text-[#525B63] dark:text-[#94A3B8] font-mono tabular-nums">
                <span dir="ltr">
                  {t.session} {session.sessionId}
                </span>
                <span className="text-[#C8C3B7] dark:text-[#334155]" aria-hidden="true">·</span>
                <span>
                  {t.expiresIn} <span dir="ltr">{countdownText}</span>
                </span>
              </div>
            )}
          </div>
        )}

        {/* SESSION TAB */}
        {activeTab === 'session' && (
          <div className="space-y-6">
            {/* Before a phone WebRTC stream is active */}
            {lifecycle !== 'connected' ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 xl:gap-12 items-center">
                {/* Left hero / controls */}
                <div className="lg:col-span-7 xl:col-span-8 flex flex-col justify-between gap-5">
                  <div className="space-y-3">
                    <h1
                      className="font-semibold tracking-tight text-[#171B1E] dark:text-[#F1F5F9] leading-[1.15]"
                      style={{
                        fontSize: 'clamp(1.95rem, 3.2vw, 2.85rem)',
                        textWrap: 'balance',
                      }}
                    >
                      {t.heroTitle}
                    </h1>
                    <p className="text-[15px] text-[#525B63] dark:text-[#94A3B8] leading-relaxed max-w-2xl">
                      {t.heroSubtitle}
                    </p>
                  </div>

                  {!session ? (
                    <div className="space-y-5">
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onClick={handleStartSession}
                          disabled={busy}
                          className="inline-flex items-center gap-2 px-6 py-2.5 rounded-lg bg-[#16A34A] text-white hover:bg-[#15803D] dark:bg-[#22C55E] dark:text-[#05140A] text-sm font-semibold dark:hover:bg-[#16A34A] transition-colors cursor-pointer disabled:opacity-60"
                        >
                          <Mic className="w-4 h-4" />
                          {busy ? t.creatingSession : t.startSession}
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab('guide')}
                          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-white text-[#171B1E] border border-[#E5E2DA] hover:bg-[#ECE8DF] dark:bg-[#121416] dark:text-[#E2E8F0] dark:border-[#2A3036] dark:hover:bg-[#181B1F] dark:hover:border-[#3A424B] dark:hover:text-[#F1F5F9] text-sm font-medium transition-colors cursor-pointer"
                        >
                          {t.firstTimeSetup}
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 pt-4 border-t border-[#E5E2DA] dark:border-[#1E2226]">
                        {[
                          { num: '01', title: t.step1Title, text: t.step1Text },
                          { num: '02', title: t.step2Title, text: t.step2Text },
                          { num: '03', title: t.step3Title, text: t.step3Text },
                        ].map((s) => (
                          <div key={s.num} className="space-y-1">
                            <div
                              dir="ltr"
                              className="text-xs font-mono text-[#15803D] dark:text-[#22C55E] tabular-nums"
                            >
                              {s.num}
                            </div>
                            <div className="text-sm font-medium text-[#171B1E] dark:text-[#F1F5F9]">
                              {s.title}
                            </div>
                            <p className="text-xs text-[#525B63] dark:text-[#94A3B8] leading-relaxed">
                              {s.text}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-5">
                      <div className="space-y-2">
                        <label
                          htmlFor="session-connect-url"
                          className="block text-xs font-medium text-[#525B63] dark:text-[#94A3B8]"
                        >
                          {t.mobileUrlLabel}
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            id="session-connect-url"
                            type="text"
                            dir="ltr"
                            readOnly
                            value={showFullUrl ? connectUrl : maskedConnectUrl}
                            onFocus={(e) => e.currentTarget.select()}
                            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-lg bg-white border border-[#E5E2DA] text-[#334155] dark:bg-[#121416] dark:border-[#1E2226] text-xs font-mono dark:text-[#CBD5E1] focus:border-[#16A34A] dark:focus:border-[#22C55E] focus:outline-none"
                          />
                          <button
                          type="button"
                          onClick={() => setShowFullUrl((prev) => !prev)}
                          className="inline-flex items-center px-3 py-2.5 rounded-lg bg-white border border-[#E5E2DA] text-[#171B1E] hover:border-[#16A34A]/60 dark:bg-[#181B1F] dark:border-[#2A3036] text-xs font-medium dark:text-[#F1F5F9] dark:hover:border-[#22C55E]/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                          {showFullUrl ? 'Hide' : 'Show'}
                          </button>
                          <button
                            type="button"
                            onClick={handleCopyLink}
                            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-white border border-[#E5E2DA] text-[#171B1E] hover:border-[#16A34A]/60 dark:bg-[#181B1F] dark:border-[#2A3036] text-xs font-medium dark:text-[#F1F5F9] dark:hover:border-[#22C55E]/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {copied ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-[#15803D] dark:text-[#22C55E]" />
                                {t.copied}
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                {t.copyLink}
                              </>
                            )}
                          </button>
                        </div>
                      </div>

                      <p className="text-xs text-[#64748B] leading-relaxed">{t.qrHint}</p>
                    </div>
                  )}
                </div>

                {/* Right QR plate */}
                <div className="lg:col-span-5 xl:col-span-4 rounded-xl bg-white border border-[#E5E2DA] dark:bg-[#121416] dark:border-[#1E2226] p-6 flex flex-col items-center justify-center gap-4 shadow-sm dark:shadow-none">
                  {session ? (
                    <>
                      {connectedSince !== null ? (
                        <div className="w-full py-10 px-4 rounded-lg border border-dashed border-[#E5E2DA] dark:border-[#2A3036] text-center space-y-2">
                          <div className="text-sm font-medium text-[#171B1E] dark:text-[#F1F5F9]">
                            Phone connected
                          </div>
                          <div className="text-xs text-[#525B63] dark:text-[#94A3B8]">
                            QR code is hidden for privacy while streaming.
                          </div>
                        </div>
                      ) : (
                        <QrCodePlate url={connectUrl} sessionId={session.sessionId} />
                      )}
                      <div className="text-center space-y-1">
                        <div className="text-xs text-[#525B63] dark:text-[#94A3B8]">
                          {t.sessionIdLabel}
                        </div>
                        <div
                          dir="ltr"
                          className="text-2xl font-mono font-medium tracking-[0.14em] text-[#171B1E] dark:text-[#F1F5F9] tabular-nums"
                        >
                          {session.sessionId}
                        </div>
                        <div className="text-xs text-[#64748B]">
                          {t.singleDeviceHint} · {t.expiresIn}{' '}
                          <span dir="ltr" className="font-mono tabular-nums text-[#525B63] dark:text-[#94A3B8]">
                            {countdownText}
                          </span>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="text-center space-y-3 max-w-xs py-2">
                      <div className="w-12 h-12 mx-auto rounded-2xl bg-[#F2EFE8] border border-[#E5E2DA] dark:bg-[#181B1F] dark:border-[#2A3036] flex items-center justify-center">
                        <Wifi className="w-6 h-6 text-[#15803D] dark:text-[#22C55E]" />
                      </div>
                      <div className="space-y-1.5">
                        <h2 className="text-base font-semibold text-[#171B1E] dark:text-[#F1F5F9]">
                          {t.readyToPairTitle}
                        </h2>
                        <p className="text-xs text-[#525B63] dark:text-[#94A3B8] leading-relaxed">
                          {t.readyToPairText}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* CONNECTED LIVE VIEW */
              <div className="space-y-8">
                {/* Connected device header & live actions */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-3 text-xs text-[#525B63] dark:text-[#94A3B8]">
                      <span>{mobileIsTestTone ? t.testAudio : t.wirelessMic}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        dir="ltr"
                        className="font-mono tabular-nums text-[#15803D] dark:text-[#22C55E]"
                      >
                        {formatDuration(elapsedSec)}
                      </span>
                    </div>
                    <h1 className="text-2xl font-semibold tracking-tight text-[#171B1E] dark:text-[#F1F5F9]">
                      {mobileDevice?.name || t.connectedDeviceFallback}
                    </h1>
                    <div className="text-xs text-[#525B63] dark:text-[#94A3B8]">
                      {mobileMuted ? (
                        <span className="inline-flex items-center gap-1.5 text-[#B45309] dark:text-[#D97706]">
                          <MicOff className="w-3.5 h-3.5" />
                          {t.phoneMuted}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-[#15803D] dark:text-[#22C55E]">
                          <Mic className="w-3.5 h-3.5" />
                          {t.receivingLiveAudio}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setOutputMuted((m) => !m)}
                      className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                        outputMuted
                          ? 'bg-[#FEF3C7] border-[#F59E0B] text-[#92400E] dark:bg-[#2B1D0E] dark:border-[#D97706]/70 dark:text-[#FCD34D]'
                          : 'bg-white border-[#E5E2DA] text-[#171B1E] hover:border-[#16A34A]/60 dark:bg-[#121416] dark:border-[#2A3036] dark:text-[#F1F5F9] dark:hover:border-[#22C55E]/60'
                      }`}
                    >
                      {outputMuted ? (
                        <>
                          <VolumeX className="w-4 h-4" />
                          {t.outputMuted}
                        </>
                      ) : (
                        <>
                          <Volume2 className="w-4 h-4" />
                          {t.muteOutput}
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={handleDisconnectPhone}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white border border-[#E5E2DA] text-[#171B1E] hover:border-[#DC2626]/60 hover:text-[#B91C1C] dark:bg-[#121416] dark:border-[#2A3036] text-xs font-medium dark:text-[#E2E8F0] dark:hover:border-[#EF4444]/60 dark:hover:text-[#FCA5A5] transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <PhoneOff className="w-4 h-4" />
                      {t.disconnectPhone}
                    </button>
                    <button
                      type="button"
                      onClick={handleEndSession}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#FEE2E2] border border-[#FECACA] text-[#B91C1C] hover:bg-[#FECACA]/70 dark:bg-[#1F1213] dark:border-[#7F1D1D] text-xs font-medium dark:text-[#FCA5A5] dark:hover:bg-[#2B1618] transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Square className="w-3.5 h-3.5" />
                      {t.endSession}
                    </button>
                  </div>
                </div>

                {/* Speaker-Leak Guard when live audio is still routed to default speakers */}
                {selectedSinkId === 'default' && !outputMuted && sinkCompat.supported && (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-lg bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] dark:bg-[#1D170C] dark:border-[#92400E] text-xs dark:text-[#FCD34D]">
                    <span className="inline-flex items-center gap-2 font-medium">
                      <AlertTriangle className="w-4 h-4 text-[#B45309] dark:text-[#D97706] shrink-0" />
                      {t.speakerLeakWarning}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      {virtualMicOutputDevice && (
                        <button
                          type="button"
                          onClick={() => void handleSelectSink(virtualMicOutputDevice.deviceId)}
                          className="px-3 py-1.5 rounded-md bg-[#16A34A] text-white hover:bg-[#15803D] dark:bg-[#22C55E] dark:text-[#05140A] font-semibold dark:hover:bg-[#16A34A] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          {t.routeToCable}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setOutputMuted(true)}
                        className="px-3 py-1.5 rounded-md bg-white border border-[#F59E0B] text-[#92400E] hover:bg-[#FDE68A]/50 dark:bg-[#2B1D0E] dark:border-[#92400E] dark:text-[#FCD34D] font-medium dark:hover:bg-[#3A2713] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        {t.mute}
                      </button>
                    </div>
                  </div>
                )}

                {/* Live Audio Signal Meter */}
                <div className="rounded-xl bg-white border border-[#E5E2DA] dark:bg-[#121416] dark:border-[#1E2226] p-6 shadow-sm dark:shadow-none">
                  <AudioMeter
                    stream={activePlaybackStream}
                    muted={outputMuted || (mobileMuted && !testRunning)}
                    label={
                      testRunning
                        ? t.meterTestSound
                        : mobileIsTestTone
                          ? t.meterIncomingTest
                          : t.meterLiveMic
                    }
                  />
                </div>
              </div>
            )}

            {/* Quick Audio Controls Strip directly below main stage */}
            <section className="pt-4 border-t border-[#E5E2DA] dark:border-[#1E2226] space-y-4">
              <div className="flex items-center justify-between gap-4">
                <h2 className="text-sm font-semibold text-[#171B1E] dark:text-[#F1F5F9] flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-[#15803D] dark:text-[#22C55E]" />
                  {t.audioOutputHeading}
                </h2>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Output device selector */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <label
                      htmlFor="quick-sink-select"
                      className="text-[#525B63] dark:text-[#94A3B8] font-medium"
                    >
                      {t.outputDeviceLabel}
                    </label>
                    <button
                      type="button"
                      onClick={refreshOutputDevices}
                      className="text-[#64748B] hover:text-[#171B1E] dark:hover:text-[#F1F5F9] transition-colors cursor-pointer"
                    >
                      {t.refreshList}
                    </button>
                  </div>
                  <select
                    id="quick-sink-select"
                    value={selectedSinkId}
                    disabled={!sinkCompat.supported}
                    onChange={(e) => void handleSelectSink(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-[#E5E2DA] text-[#171B1E] dark:bg-[#121416] dark:border-[#1E2226] text-sm dark:text-[#F1F5F9] focus:border-[#16A34A] dark:focus:border-[#22C55E] focus:outline-none disabled:opacity-50"
                  >
                    <option value="default">{t.systemDefaultOutput}</option>
                    {outputDevices
                      .filter((d) => d.deviceId !== 'default')
                      .map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `${t.audioOutputHeading} ${idx + 1}`}
                        </option>
                      ))}
                  </select>
                  {!sinkCompat.supported ? (
                    <p className="text-xs text-[#B45309] dark:text-[#D97706] leading-relaxed">
                      {t.sinkUnsupportedLeakGuard}
                    </p>
                  ) : sinkRoutingFailed ? (
                    <p className="text-xs text-[#B91C1C] dark:text-[#FCA5A5] leading-relaxed">
                      {t.sinkFailedLeakGuard}
                    </p>
                  ) : sinkError ? (
                    <p className="text-xs text-[#B91C1C] dark:text-[#EF4444]">{sinkError}</p>
                  ) : autoCableNotice && vbCableDetected && selectedSinkId !== 'default' ? (
                    <p className="text-xs text-[#15803D] dark:text-[#22C55E] font-medium inline-flex items-center gap-1.5">
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      {t.autoCableApplied}
                    </p>
                  ) : vbCableDetected ? (
                    <p className="text-xs text-[#15803D] dark:text-[#22C55E]">
                      {isDesktopCompanion
                        ? `${t.autoRoutedPrefix} ${virtualMicOutputDevice?.label || 'virtual microphone'}.`
                        : `${t.detectedPrefix} ${virtualMicOutputDevice?.label || 'CABLE Input'}`}
                    </p>
                  ) : (
                    <p className="text-xs text-[#64748B]">{t.selectCableHint}</p>
                  )}

                  {/* Test sound button + routing helper text */}
                  <div className="pt-2 space-y-1.5">
                    <button
                      type="button"
                      onClick={handleToggleSyntheticTest}
                      className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        testRunning
                          ? 'bg-[#FEE2E2] border border-[#FECACA] text-[#B91C1C] dark:bg-[#1F1213] dark:border-[#7F1D1D] dark:text-[#FCA5A5]'
                          : 'bg-white border border-[#E5E2DA] text-[#171B1E] hover:border-[#16A34A]/60 dark:bg-[#121416] dark:border-[#2A3036] dark:text-[#F1F5F9] dark:hover:border-[#22C55E]/60'
                      }`}
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                      {testRunning ? t.stopTestSound : t.playTestSound}
                    </button>
                    <p className="text-xs text-[#64748B] leading-relaxed">
                      {isSelectedOutputVirtualCable
                        ? lang === 'ar'
                          ? 'مسمعتش صوت في السبيكر؟ يبقى شغّال صح ورايح للمايك. لو سمعت صوت يبقى في مشكلة في التوجيه.'
                          : "No sound from your speakers? Good — audio is routing straight to the virtual mic. If you hear it, routing isn't working."
                        : lang === 'ar'
                          ? 'المفروض تسمع نغمة الاختبار من مخرج الصوت المختار.'
                          : 'You should hear the test tone on your selected output device.'}
                    </p>
                  </div>
                </div>

                {/* Output volume */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <label
                      htmlFor="quick-output-vol"
                      className="text-[#525B63] dark:text-[#94A3B8] font-medium"
                    >
                      {t.outputVolumeLabel}
                    </label>
                    <span
                      dir="ltr"
                      className="font-mono tabular-nums text-[#171B1E] dark:text-[#F1F5F9]"
                    >
                      {outputMuted ? t.meterMuted : `${Math.round(outputVolume * 100)}%`}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => setOutputMuted((m) => !m)}
                      aria-label={outputMuted ? t.unmuteOutputAria : t.muteOutputAria}
                      className="w-9 h-9 rounded-lg bg-white border border-[#E5E2DA] text-[#171B1E] hover:bg-[#ECE8DF] dark:bg-[#121416] dark:border-[#2A3036] flex items-center justify-center dark:text-[#E2E8F0] dark:hover:bg-[#181B1F] dark:hover:border-[#3A424B] shrink-0 cursor-pointer"
                    >
                      {outputMuted ? (
                        <VolumeX className="w-4 h-4 text-[#B45309] dark:text-[#D97706]" />
                      ) : (
                        <Volume2 className="w-4 h-4 text-[#15803D] dark:text-[#22C55E]" />
                      )}
                    </button>
                    <input
                      id="quick-output-vol"
                      type="range"
                      dir="ltr"
                      min={0}
                      max={1.5}
                      step={0.01}
                      value={outputVolume}
                      onChange={(e) => {
                        setOutputMuted(false);
                        setOutputVolume(Number(e.target.value));
                      }}
                      className="studio-slider flex-1"
                    />
                  </div>
                  <p className="text-xs text-[#64748B]">{t.volumeHint}</p>
                </div>
              </div>

              {testRunning && lifecycle !== 'connected' && (
                <div className="rounded-xl bg-white border border-[#E5E2DA] dark:bg-[#121416] dark:border-[#1E2226] p-5">
                  <AudioMeter
                    stream={testStream}
                    muted={outputMuted}
                    compact
                    label={t.meterTestSound}
                  />
                </div>
              )}

              {/* Compact VB-CABLE Readiness Strip */}
              <div className="pt-4 border-t border-[#E5E2DA] dark:border-[#1E2226] space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-[#171B1E] dark:text-[#E2E8F0]" dir="ltr">
                      {t.vbCable}
                    </span>
                    <span className="text-[#C8C3B7] dark:text-[#334155]" aria-hidden="true">·</span>
                    <span
                      className={
                        vbCableDetected
                          ? 'text-[#15803D] dark:text-[#22C55E] font-medium'
                          : deviceLabelsHidden
                            ? micPermissionDenied
                              ? 'text-[#B91C1C] dark:text-[#FCA5A5] font-medium'
                              : 'text-[#525B63] dark:text-[#CBD5E1] font-medium'
                            : 'text-[#B45309] dark:text-[#D97706] font-medium'
                      }
                    >
                      {vbCableDetected
                        ? t.vbDetected
                        : deviceLabelsHidden
                          ? micPermissionDenied
                            ? t.vbPermissionDenied
                            : t.vbPermissionNeeded
                          : t.vbMissing}
                    </span>
                  </div>

                  <div className="flex items-center gap-3">
                    {!vbCableDetected && deviceLabelsHidden && (
                      <button
                        type="button"
                        onClick={() => void handleUnlockLabelsForAutoCable()}
                        disabled={unlockingLabels}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#16A34A] hover:bg-[#15803D] text-white dark:bg-[#22C55E] dark:hover:bg-[#16A34A] dark:text-[#05140A] font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                      >
                        {t.autoCableUnlockBtn}
                      </button>
                    )}
                    {!vbCableDetected && !deviceLabelsHidden && (
                      <a
                        href="https://vb-audio.com/Cable/"
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex items-center gap-1.5 text-[#15803D] hover:text-[#166534] dark:text-[#22C55E] dark:hover:text-[#4ADE80] font-medium transition-colors whitespace-nowrap"
                      >
                        {t.downloadVbCable}
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void refreshOutputDevices()}
                      disabled={checkingDevices}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white border border-[#E5E2DA] text-[#171B1E] hover:border-[#16A34A]/60 dark:bg-[#121416] dark:border-[#2A3036] dark:text-[#E2E8F0] dark:hover:border-[#22C55E]/60 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${checkingDevices ? 'animate-spin' : ''}`}
                      />
                      {t.recheck}
                    </button>
                  </div>
                </div>
                <p className="text-xs text-[#64748B]">{t.vbTip}</p>
              </div>

              {/* Collapsed Advanced section */}
              <div className="pt-4 border-t border-[#E5E2DA] dark:border-[#1E2226] space-y-4">
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                  aria-expanded={advancedOpen}
                  className="inline-flex items-center gap-2 text-xs font-medium text-[#525B63] hover:text-[#171B1E] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] transition-colors cursor-pointer"
                >
                  <ChevronDown
                    className={`w-4 h-4 transition-transform duration-200 ${
                      advancedOpen ? 'rotate-180 text-[#16A34A] dark:text-[#22C55E]' : ''
                    }`}
                  />
                  {t.advanced}
                </button>

                {advancedOpen && (
                  <div className="space-y-8 pt-2">
                    {/* Quick utility actions */}
                    {session && (
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onClick={handleRegenerateSession}
                          disabled={busy}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white border border-[#E5E2DA] text-[#171B1E] hover:border-[#16A34A]/60 dark:bg-[#121416] dark:border-[#2A3036] text-xs font-medium dark:text-[#E2E8F0] dark:hover:border-[#22C55E]/60 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          {t.regenerateQr}
                        </button>
                      </div>
                    )}

                    {/* WebRTC connection stats */}
                    <div className="space-y-3 pt-4 border-t border-[#E5E2DA] dark:border-[#1E2226]">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-[#171B1E] dark:text-[#E2E8F0]">
                          {t.connectionStats}
                        </span>
                        {metrics.candidateType && (
                          <span className="font-mono text-[#64748B]" dir="ltr">
                            {t.pathPrefix} {metrics.candidateType}
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-6 gap-y-4">
                        {[
                          {
                            label: t.statRtt,
                            value: metrics.rttMs !== null ? `${metrics.rttMs} ms` : '—',
                            sub: t.statRttSub,
                          },
                          {
                            label: t.statJitter,
                            value: metrics.jitterMs !== null ? `${metrics.jitterMs} ms` : '—',
                            sub: t.statJitterSub,
                          },
                          {
                            label: t.statLoss,
                            value:
                              metrics.packetLossPct !== null
                                ? `${metrics.packetLossPct.toFixed(1)}%`
                                : '—',
                            sub: t.statLossSub,
                          },
                          {
                            label: t.statBitrate,
                            value:
                              metrics.bitrateKbps !== null ? `${metrics.bitrateKbps} kbps` : '—',
                            sub: t.statBitrateSub,
                          },
                          {
                            label: t.statCodec,
                            value: metrics.codec || '—',
                            sub: t.statCodecSub,
                          },
                          {
                            label: t.statQuality,
                            value: lifecycle === 'connected' ? metrics.qualityLabel : '—',
                            sub:
                              lifecycle === 'connected'
                                ? metrics.rttMs !== null
                                  ? t.statRttSub
                                  : t.statQualitySampling
                                : t.statQualityOffline,
                          },
                        ].map((stat) => (
                          <div key={stat.label} className="space-y-1">
                            <div className="text-[11px] text-[#525B63] dark:text-[#94A3B8]">
                              {stat.label}
                            </div>
                            <div
                              dir="ltr"
                              className={`text-base font-mono font-medium tabular-nums ${
                                stat.label === t.statQuality && stat.value === 'Excellent'
                                  ? 'text-[#15803D] dark:text-[#22C55E]'
                                  : stat.label === t.statQuality && stat.value === 'Poor'
                                    ? 'text-[#B91C1C] dark:text-[#EF4444]'
                                    : 'text-[#171B1E] dark:text-[#F1F5F9]'
                              }`}
                            >
                              {stat.value}
                            </div>
                            <div className="text-[11px] text-[#64748B]">{stat.sub}</div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Phone microphone processing */}
                    <div className="space-y-4 pt-4 border-t border-[#E5E2DA] dark:border-[#1E2226]">
                      <div className="flex items-center justify-between gap-4">
                        <h3 className="text-xs font-medium text-[#171B1E] dark:text-[#E2E8F0]">
                          {t.phoneProcessing}
                        </h3>
                        <span className="text-[11px] text-[#64748B]">
                          {lifecycle === 'connected' ? t.syncedLive : t.appliedOnConnect}
                        </span>
                      </div>

                      <div className="space-y-3">
                        {[
                          {
                            key: 'noiseSuppression' as const,
                            label: t.noiseSuppression,
                            desc: t.noiseSuppressionDesc,
                            reported: mobileAppliedConstraints?.noiseSuppression,
                          },
                          {
                            key: 'echoCancellation' as const,
                            label: t.echoCancellation,
                            desc: t.echoCancellationDesc,
                            reported: mobileAppliedConstraints?.echoCancellation,
                          },
                          {
                            key: 'autoGainControl' as const,
                            label: t.autoGainControl,
                            desc: t.autoGainControlDesc,
                            reported: mobileAppliedConstraints?.autoGainControl,
                          },
                        ].map((item) => (
                          <label
                            key={item.key}
                            className="flex items-start justify-between gap-4 pb-3 border-b border-[#E5E2DA] dark:border-[#1E2226] cursor-pointer"
                          >
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-2 text-xs font-medium text-[#171B1E] dark:text-[#F1F5F9]">
                                <span>{item.label}</span>
                                {typeof item.reported === 'boolean' && (
                                  <span className="text-[11px] font-mono text-[#64748B]">
                                    {t.browserPrefix}{' '}
                                    {item.reported ? t.browserOn : t.browserOff}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-[#525B63] dark:text-[#94A3B8]">
                                {item.desc}
                              </p>
                            </div>
                            <input
                              type="checkbox"
                              checked={processing[item.key]}
                              onChange={(e) =>
                                updateProcessing({ [item.key]: e.target.checked })
                              }
                              className="mt-1 h-4 w-4 accent-[#16A34A] dark:accent-[#22C55E] shrink-0 cursor-pointer"
                            />
                          </label>
                        ))}

                        <div className="space-y-2 pt-1 max-w-md">
                          <div className="flex items-center justify-between text-xs">
                            <label
                              htmlFor="remote-input-gain"
                              className="text-[#525B63] dark:text-[#94A3B8]"
                            >
                              {t.mobileInputGain} {!mobileInputGainSupported && t.unsupported}
                            </label>
                            <span
                              dir="ltr"
                              className="font-mono tabular-nums text-[#171B1E] dark:text-[#F1F5F9]"
                            >
                              {Math.round(processing.inputGain * 100)}%
                            </span>
                          </div>
                          <input
                            id="remote-input-gain"
                            type="range"
                            dir="ltr"
                            min={0.5}
                            max={2.0}
                            step={0.05}
                            disabled={!mobileInputGainSupported}
                            value={processing.inputGain}
                            onChange={(e) =>
                              updateProcessing({ inputGain: Number(e.target.value) })
                            }
                            className="studio-slider w-full"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Speaker echo gate (AudioWorklet, desktop output path) */}
                    <div className="space-y-3 pt-4 border-t border-[#E5E2DA] dark:border-[#1E2226]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <h3 className="text-xs font-medium text-[#171B1E] dark:text-[#E2E8F0]">
                            {t.echoGateTitle}
                          </h3>
                          <p className="text-xs text-[#525B63] dark:text-[#94A3B8]">
                            {t.echoGateDesc}
                          </p>
                        </div>
                        {echoGateMode !== 'off' && (
                          <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-[#525B63] dark:text-[#94A3B8]">
                            <span
                              className={`inline-block h-2 w-2 rounded-full ${
                                gateStatus.open
                                  ? 'bg-[#16A34A] dark:bg-[#22C55E]'
                                  : 'bg-[#94A3B8] dark:bg-[#475569]'
                              }`}
                            />
                            <span>{gateStatus.open ? t.echoGateOpen : t.echoGateClosed}</span>
                            <span dir="ltr" className="text-[#171B1E] dark:text-[#F1F5F9]">
                              {Math.max(-60, Math.round(gateStatus.levelDb))} dB
                            </span>
                          </div>
                        )}
                      </div>

                      <div
                        role="group"
                        aria-label={t.echoGateTitle}
                        className="inline-flex flex-wrap rounded border border-[#D8D4CB] dark:border-[#2C3136] overflow-hidden"
                      >
                        {(
                          [
                            { id: 'off', label: t.echoGateOff },
                            { id: 'light', label: t.echoGateLight },
                            { id: 'medium', label: t.echoGateMedium },
                            { id: 'strong', label: t.echoGateStrong },
                          ] as const
                        ).map((opt) => {
                          const active = echoGateMode === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => handleSelectEchoGateMode(opt.id)}
                              className={`px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[#16A34A] text-white dark:bg-[#22C55E] dark:text-[#0B0E11]'
                                  : 'bg-transparent text-[#525B63] dark:text-[#94A3B8] hover:bg-[#ECEAE3] dark:hover:bg-[#1E2226]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>

                      {echoGateMode !== 'off' && (
                        <div className="space-y-3 pt-1 max-w-md">
                          <div className="space-y-2">
                            <div className="flex items-center justify-between text-xs">
                              <label
                                htmlFor="echo-gate-threshold"
                                className="text-[#525B63] dark:text-[#94A3B8]"
                              >
                                {t.echoGateThreshold}
                              </label>
                              <span
                                dir="ltr"
                                className="font-mono tabular-nums text-[#171B1E] dark:text-[#F1F5F9]"
                              >
                                {echoGateThresholdDb} dB
                              </span>
                            </div>
                            <input
                              id="echo-gate-threshold"
                              type="range"
                              dir="ltr"
                              min={-60}
                              max={-15}
                              step={1}
                              value={echoGateThresholdDb}
                              onChange={(e) =>
                                setEchoGateThresholdDb(clampGateThreshold(Number(e.target.value)))
                              }
                              className="studio-slider w-full"
                            />
                          </div>

                          <div className="space-y-1">
                            <button
                              type="button"
                              disabled={calibrating || !activePlaybackStream}
                              onClick={handleStartEchoCalibration}
                              className="px-3 py-1.5 text-xs font-medium rounded border border-[#D8D4CB] dark:border-[#2C3136] text-[#171B1E] dark:text-[#F1F5F9] hover:bg-[#ECEAE3] dark:hover:bg-[#1E2226] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
                            >
                              {calibrating ? t.echoGateCalibrating : t.echoGateCalibrate}
                            </button>
                            <p className="text-[11px] text-[#64748B]">
                              {t.echoGateCalibrateHint}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {/* VB-CABLE SETUP TAB */}
        {activeTab === 'guide' && <VbCableGuide />}
      </main>

      <AppFooter variant="desktop" />

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        ttlMinutes={ttlMinutes}
        onTtlChange={setTtlMinutes}
        preferOpusLowLatency={processing.preferOpusLowLatency}
        onPreferOpusLowLatencyChange={(enabled) =>
          updateProcessing({ preferOpusLowLatency: enabled })
        }
        hasActiveSession={Boolean(session)}
      />
    </div>
  );
}
