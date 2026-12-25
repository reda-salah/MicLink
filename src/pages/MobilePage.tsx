import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  FlaskConical,
  Mic,
  MicOff,
  Moon,
  PhoneOff,
  ShieldAlert,
  Sun,
} from 'lucide-react';
import { AppFooter } from '../components/AppFooter.tsx';
import { AudioMeter } from '../components/AudioMeter.tsx';
import { MicLinkLogo } from '../components/MicLinkLogo.tsx';
import { usePreferences } from '../lib/preferences.tsx';
import { fetchIceConfig, validateSessionToken } from '../lib/api.ts';
import {
  acquireWakeLock,
  createSyntheticTestStream,
  detectDeviceInfo,
  formatCountdown,
  isWakeLockSupported,
  mapMicErrorMessage,
  preferOpusInSdp,
  type SyntheticTestStreamHandle,
} from '../lib/audioUtils.ts';
import { SignalingClient, type SignalingStatus } from '../lib/signalingClient.ts';
import { WebRTCStatsMonitor } from '../lib/webrtcStats.ts';
import type {
  AppliedAudioConstraintsReport,
  AudioProcessingSettings,
  IceConfigResponse,
  SignalingMessage,
  WebRTCMetrics,
} from '../types/miclink.ts';

interface MobilePageProps {
  sessionId: string;
  token: string;
  isTestMode?: boolean;
}

type MobileStage =
  | 'validating'
  | 'invalid'
  | 'ready'
  | 'requesting_mic'
  | 'connecting'
  | 'streaming'
  | 'disconnected'
  | 'error';

const DEFAULT_SETTINGS: AudioProcessingSettings = {
  noiseSuppression: false,
  echoCancellation: false,
  autoGainControl: false,
  inputGain: 1.0,
  preferOpusLowLatency: true,
};

export function MobilePage({ sessionId, token, isTestMode = false }: MobilePageProps) {
  const { theme, toggleTheme, toggleLang, t } = usePreferences();
  const [stage, setStage] = useState<MobileStage>('validating');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [desktopOnline, setDesktopOnline] = useState(false);
  const [signalingStatus, setSignalingStatus] = useState<SignalingStatus>('idle');
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [countdownText, setCountdownText] = useState('—');

  const [muted, setMuted] = useState(false);
  const [settings, setSettings] = useState<AudioProcessingSettings>(DEFAULT_SETTINGS);
  const [appliedConstraints, setAppliedConstraints] =
    useState<AppliedAudioConstraintsReport | null>(null);

  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>('');
  const [activeStream, setActiveStream] = useState<MediaStream | null>(null);

  const [wakeLockActive, setWakeLockActive] = useState(false);
  const wakeLockAvailable = useMemo(() => isWakeLockSupported(), []);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  const [metrics, setMetrics] = useState<WebRTCMetrics | null>(null);
  const [iceConfig, setIceConfig] = useState<IceConfigResponse | null>(null);

  const signalingRef = useRef<SignalingClient | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const rawMicStreamRef = useRef<MediaStream | null>(null);
  const syntheticRef = useRef<SyntheticTestStreamHandle | null>(null);
  const gainCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const outgoingTrackRef = useRef<MediaStreamTrack | null>(null);
  const iceQueueRef = useRef<RTCIceCandidateInit[]>([]);
  const statsMonitorRef = useRef(new WebRTCStatsMonitor());
  const settingsRef = useRef(settings);
  const mutedRef = useRef(muted);

  settingsRef.current = settings;
  mutedRef.current = muted;

  const listMicrophones = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === 'audioinput');
      setInputDevices(inputs);
    } catch {
      // ignore
    }
  }, []);

  const reportAudioState = useCallback(
    (mutedValue: boolean, constraints?: AppliedAudioConstraintsReport | null) => {
      signalingRef.current?.send({
        type: 'peer:audio-state',
        muted: mutedValue,
        isTestTone: isTestMode,
        constraints: constraints ?? undefined,
        inputGainSupported: !isTestMode,
      });
    },
    [isTestMode]
  );

  const releaseWakeLock = useCallback(() => {
    const sentinel = wakeLockRef.current;
    wakeLockRef.current = null;
    if (sentinel) {
      void sentinel.release().catch(() => {});
    }
    setWakeLockActive(false);
  }, []);

  const ensureWakeLock = useCallback(async () => {
    if (!wakeLockAvailable) return;
    const sentinel = await acquireWakeLock();
    if (sentinel) {
      wakeLockRef.current = sentinel;
      setWakeLockActive(true);
      sentinel.addEventListener('release', () => {
        if (wakeLockRef.current === sentinel) {
          wakeLockRef.current = null;
          setWakeLockActive(false);
        }
      });
    }
  }, [wakeLockAvailable]);

  const stopMediaPipeline = useCallback(() => {
    if (syntheticRef.current) {
      syntheticRef.current.stop();
      syntheticRef.current = null;
    }
    if (rawMicStreamRef.current) {
      for (const track of rawMicStreamRef.current.getTracks()) {
        track.stop();
      }
      rawMicStreamRef.current = null;
    }
    if (outgoingTrackRef.current) {
      outgoingTrackRef.current.stop();
      outgoingTrackRef.current = null;
    }
    if (gainCtxRef.current) {
      void gainCtxRef.current.close().catch(() => {});
      gainCtxRef.current = null;
      gainNodeRef.current = null;
    }
    setActiveStream(null);
  }, []);

  const closePeerConnection = useCallback(() => {
    iceQueueRef.current = [];
    statsMonitorRef.current.reset();
    if (pcRef.current) {
      try {
        pcRef.current.close();
      } catch {
        // ignore
      }
      pcRef.current = null;
    }
    setMetrics(null);
  }, []);

  const applyRemoteSettings = useCallback(
    async (nextSettings: AudioProcessingSettings) => {
      setSettings(nextSettings);
      const rawStream = rawMicStreamRef.current;
      const clampedGain = Math.max(0.2, Math.min(2.0, nextSettings.inputGain));

      if (gainNodeRef.current && gainCtxRef.current) {
        gainNodeRef.current.gain.setTargetAtTime(
          clampedGain,
          gainCtxRef.current.currentTime,
          0.02
        );
      } else if (
        rawStream &&
        !isTestMode &&
        Math.abs(clampedGain - 1.0) > 0.02
      ) {
        try {
          const ctx = new AudioContext();
          const source = ctx.createMediaStreamSource(rawStream);
          const gain = ctx.createGain();
          gain.gain.value = clampedGain;
          const dest = ctx.createMediaStreamDestination();
          source.connect(gain);
          gain.connect(dest);
          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => {});
          }
          if (ctx.state === 'running') {
            const newTrack = dest.stream.getAudioTracks()[0];
            if (newTrack) {
              newTrack.enabled = !mutedRef.current;
              gainCtxRef.current = ctx;
              gainNodeRef.current = gain;
              outgoingTrackRef.current = newTrack;
              setActiveStream(dest.stream);
              const audioSender = pcRef.current
                ?.getSenders()
                .find((s) => s.track?.kind === 'audio');
              if (audioSender) {
                await audioSender.replaceTrack(newTrack).catch(() => {});
              }
            }
          } else {
            void ctx.close().catch(() => {});
          }
        } catch {
          // Keep raw track if GainNode cannot initialize
        }
      }

      const rawTrack = rawStream?.getAudioTracks()[0];
      if (rawTrack && !isTestMode) {
        try {
          await rawTrack.applyConstraints({
            echoCancellation: nextSettings.echoCancellation,
            noiseSuppression: nextSettings.noiseSuppression,
            autoGainControl: nextSettings.autoGainControl,
          });
        } catch {
          // Some mobile browsers ignore dynamic constraint updates; we report actual settings below
        }
        const actual = rawTrack.getSettings();
        const report: AppliedAudioConstraintsReport = {
          sampleRate: actual.sampleRate,
          channelCount: actual.channelCount,
          echoCancellation:
            typeof actual.echoCancellation === 'boolean'
              ? actual.echoCancellation
              : undefined,
          noiseSuppression:
            typeof actual.noiseSuppression === 'boolean'
              ? actual.noiseSuppression
              : undefined,
          autoGainControl:
            typeof actual.autoGainControl === 'boolean'
              ? actual.autoGainControl
              : undefined,
          deviceLabel: rawTrack.label || undefined,
        };
        setAppliedConstraints(report);
        reportAudioState(mutedRef.current, report);
      }
    },
    [isTestMode, reportAudioState]
  );

  const iceConfigRef = useRef<IceConfigResponse | null>(null);
  const appliedConstraintsRef = useRef<AppliedAudioConstraintsReport | null>(null);
  const handleOfferRef = useRef<(sdp: RTCSessionDescriptionInit) => Promise<void>>(async () => {});
  const applyRemoteSettingsRef = useRef<(next: AudioProcessingSettings) => Promise<void>>(async () => {});
  const closePeerConnectionRef = useRef<() => void>(() => {});
  const stopMediaPipelineRef = useRef<() => void>(() => {});
  const releaseWakeLockRef = useRef<() => void>(() => {});

  iceConfigRef.current = iceConfig;
  appliedConstraintsRef.current = appliedConstraints;
  applyRemoteSettingsRef.current = applyRemoteSettings;
  closePeerConnectionRef.current = closePeerConnection;
  stopMediaPipelineRef.current = stopMediaPipeline;
  releaseWakeLockRef.current = releaseWakeLock;

  const handleOffer = useCallback(
    async (sdp: RTCSessionDescriptionInit) => {
      const track = outgoingTrackRef.current;
      if (!track) {
        setErrorMsg('Microphone stream is not active yet.');
        return;
      }

      closePeerConnection();
      setStage('connecting');

      const currentIce = iceConfigRef.current;
      const servers = currentIce?.iceServers ?? [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ];
      const pc = new RTCPeerConnection({ iceServers: servers });
      pcRef.current = pc;

      const streamForSend = new MediaStream([track]);
      pc.addTrack(track, streamForSend);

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
          setStage('streaming');
          setErrorMsg(null);
          reportAudioState(mutedRef.current, appliedConstraintsRef.current);
        } else if (pc.iceConnectionState === 'failed') {
          setStage('error');
          setErrorMsg(
            iceConfigRef.current?.turnConfigured
              ? 'Could not establish audio link. Tap Activate Microphone to retry.'
              : 'Direct peer-to-peer connection failed. Make sure phone and laptop are on the same Wi-Fi network.'
          );
        }
      };

      pc.onconnectionstatechange = () => {
        if (pcRef.current !== pc) return;
        switch (pc.connectionState) {
          case 'connected':
            setStage('streaming');
            setErrorMsg(null);
            reportAudioState(mutedRef.current, appliedConstraintsRef.current);
            break;
          case 'connecting':
            setStage('connecting');
            break;
          case 'failed':
            setStage('error');
            setErrorMsg(
              iceConfigRef.current?.turnConfigured
                ? 'Could not establish audio link. Tap Activate Microphone to retry.'
                : 'Direct peer-to-peer connection failed. Ensure both devices share the same Wi-Fi network.'
            );
            break;
          case 'disconnected':
            setStage('connecting');
            break;
        }
      };

      try {
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        while (iceQueueRef.current.length > 0) {
          const cand = iceQueueRef.current.shift();
          if (cand) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
        }
        const answer = await pc.createAnswer();
        const tunedSdp = preferOpusInSdp(
          answer.sdp || '',
          settingsRef.current.preferOpusLowLatency
        );
        await pc.setLocalDescription({ type: answer.type, sdp: tunedSdp });
        signalingRef.current?.send({
          type: 'webrtc:answer',
          sdp: { type: answer.type, sdp: tunedSdp },
        });
      } catch (err) {
        setStage('error');
        setErrorMsg(
          err instanceof Error ? `WebRTC answer failed: ${err.message}` : 'Connection failed.'
        );
      }
    },
    [closePeerConnection, reportAudioState]
  );

  handleOfferRef.current = handleOffer;

  // Step 1: Validate room token & connect Firebase Realtime Database signaling
  useEffect(() => {
    let active = true;

    const boot = async () => {
      if (!sessionId || !token) {
        setStage('invalid');
        setErrorCode('INVALID_TOKEN');
        setErrorMsg('Missing session ID or connection token in the URL.');
        return;
      }

      try {
        const [validation, cfg] = await Promise.all([
          validateSessionToken(sessionId, token),
          fetchIceConfig().catch(() => null),
        ]);
        if (!active) return;
        if (cfg) setIceConfig(cfg);

        if (!validation.valid) {
          setStage('invalid');
          setErrorCode(validation.code || 'INVALID_TOKEN');
          setErrorMsg(validation.error || 'Unable to join this session.');
          return;
        }

        if (validation.mobileOccupied) {
          setStage('invalid');
          setErrorCode('OCCUPIED');
          setErrorMsg('Another mobile microphone is already connected to this session.');
          return;
        }

        setDesktopOnline(validation.desktopConnected);
        setExpiresAt(validation.expiresAt ?? null);
        setStage('ready');

        const client = new SignalingClient({
          sessionId,
          role: 'mobile',
          token,
          onMessage: (msg: SignalingMessage) => {
            switch (msg.type) {
              case 'session:state':
                setDesktopOnline(msg.desktopConnected);
                if (msg.expiresAt) {
                  setExpiresAt(msg.expiresAt);
                }
                break;
              case 'peer:joined':
                if (msg.role === 'desktop') setDesktopOnline(true);
                break;
              case 'peer:left':
                if (msg.role === 'desktop') {
                  setDesktopOnline(false);
                  closePeerConnectionRef.current();
                  setStage('ready');
                }
                break;
              case 'webrtc:offer':
                void handleOfferRef.current(msg.sdp);
                break;
              case 'webrtc:ice-candidate': {
                const pc = pcRef.current;
                if (!pc || !pc.remoteDescription) {
                  iceQueueRef.current.push(msg.candidate);
                  return;
                }
                void pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
                break;
              }
              case 'peer:audio-settings':
                void applyRemoteSettingsRef.current(msg.settings);
                break;
              case 'session:ended':
                closePeerConnectionRef.current();
                stopMediaPipelineRef.current();
                releaseWakeLockRef.current();
                setExpiresAt(null);
                setStage('invalid');
                setErrorCode('ENDED');
                setErrorMsg(msg.reason || 'This session was ended by the desktop host.');
                break;
              case 'session:expired':
                closePeerConnectionRef.current();
                stopMediaPipelineRef.current();
                releaseWakeLockRef.current();
                setExpiresAt(null);
                setStage('invalid');
                setErrorCode('EXPIRED');
                setErrorMsg('This session has expired. Scan a new QR code on your PC.');
                break;
              case 'error':
                setErrorMsg(msg.message);
                if (msg.code === 'OCCUPIED') {
                  setStage('invalid');
                  setErrorCode('OCCUPIED');
                }
                break;
            }
          },
          onStatusChange: (status, detail) => {
            setSignalingStatus(status);
            if (status === 'open') {
              client.send({
                type: 'peer:device-info',
                device: detectDeviceInfo(isTestMode),
              });
            } else if (status === 'error' && detail) {
              setErrorMsg(detail);
            }
          },
        });
        signalingRef.current = client;
        client.connect();
      } catch (err) {
        if (!active) return;
        setStage('error');
        setErrorMsg(err instanceof Error ? err.message : 'Unable to reach signaling service.');
      }
    };

    void boot();

    return () => {
      active = false;
      closePeerConnection();
      stopMediaPipeline();
      releaseWakeLock();
      signalingRef.current?.close();
    };
    // Intentionally run once per sessionId/token/testMode mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, token, isTestMode]);

  // Reacquire wake lock when returning to foreground while streaming
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && stage === 'streaming') {
        void ensureWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [ensureWakeLock, stage]);

  // Poll outbound WebRTC stats while streaming
  useEffect(() => {
    if (stage !== 'streaming') return;
    const timer = window.setInterval(() => {
      const pc = pcRef.current;
      if (!pc) return;
      void statsMonitorRef.current
        .sample(pc, 'outbound')
        .then((snap) => setMetrics(snap))
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [stage]);

  // Warn before accidentally refreshing or leaving during an active session
  const hasActiveSession =
    stage === 'ready' ||
    stage === 'requesting_mic' ||
    stage === 'connecting' ||
    stage === 'streaming';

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

  // Live session expiration countdown using desktop's authoritative expiresAt timestamp
  const showCountdown =
    Boolean(expiresAt) &&
    (hasActiveSession || stage === 'error');

  useEffect(() => {
    if (!showCountdown || !expiresAt) {
      setCountdownText('—');
      return undefined;
    }
    setCountdownText(formatCountdown(expiresAt));
    const timer = window.setInterval(() => {
      setCountdownText(formatCountdown(expiresAt));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [showCountdown, expiresAt]);

  // Start capturing real microphone (or clearly labeled synthetic test sender)
  const startStreaming = async (overrideDeviceId?: string) => {
    setErrorMsg(null);
    setStage('requesting_mic');
    stopMediaPipeline();

    try {
      if (isTestMode) {
        const handle = createSyntheticTestStream('chime');
        syntheticRef.current = handle;
        const track = handle.stream.getAudioTracks()[0];
        outgoingTrackRef.current = track;
        setActiveStream(handle.stream);
        const report: AppliedAudioConstraintsReport = {
          sampleRate: 48000,
          channelCount: 1,
          deviceLabel: 'Synthetic Test Generator (Not Microphone)',
        };
        setAppliedConstraints(report);
        reportAudioState(false, report);
      } else {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error(
            'Your browser does not support microphone capture (getUserMedia). Use Chrome on Android or Safari on iOS over HTTPS.'
          );
        }

        const deviceToUse = overrideDeviceId ?? selectedMicId;
        const constraints: MediaStreamConstraints = {
          audio: {
            channelCount: { ideal: 1 },
            sampleRate: { ideal: 48000 },
            echoCancellation: settingsRef.current.echoCancellation,
            noiseSuppression: settingsRef.current.noiseSuppression,
            autoGainControl: settingsRef.current.autoGainControl,
            ...(deviceToUse ? { deviceId: { exact: deviceToUse } } : {}),
          },
          video: false,
        };

        const rawStream = await navigator.mediaDevices.getUserMedia(constraints);
        rawMicStreamRef.current = rawStream;
        await listMicrophones();

        const rawTrack = rawStream.getAudioTracks()[0];
        if (!selectedMicId && rawTrack?.getSettings().deviceId) {
          setSelectedMicId(rawTrack.getSettings().deviceId || '');
        }

        // Send raw mic track directly at unity gain for maximum iOS/Android reliability
        // and lowest latency. Engage Web Audio GainNode only when inputGain != 1.0.
        let outgoingTrack = rawTrack;
        let displayStream = rawStream;
        const needsMobileGain = Math.abs(settingsRef.current.inputGain - 1.0) > 0.02;
        if (needsMobileGain) {
          try {
            const ctx = new AudioContext();
            const source = ctx.createMediaStreamSource(rawStream);
            const gain = ctx.createGain();
            gain.gain.value = settingsRef.current.inputGain;
            const dest = ctx.createMediaStreamDestination();
            source.connect(gain);
            gain.connect(dest);
            if (ctx.state === 'suspended') {
              await ctx.resume().catch(() => {});
            }
            if (ctx.state === 'running') {
              gainCtxRef.current = ctx;
              gainNodeRef.current = gain;
              outgoingTrack = dest.stream.getAudioTracks()[0];
              displayStream = dest.stream;
            } else {
              void ctx.close().catch(() => {});
            }
          } catch {
            // Fall back to raw track directly if AudioContext fails
          }
        }

        outgoingTrackRef.current = outgoingTrack;
        setActiveStream(displayStream);

        const actual = rawTrack.getSettings();
        const report: AppliedAudioConstraintsReport = {
          sampleRate: actual.sampleRate,
          channelCount: actual.channelCount,
          echoCancellation:
            typeof actual.echoCancellation === 'boolean'
              ? actual.echoCancellation
              : undefined,
          noiseSuppression:
            typeof actual.noiseSuppression === 'boolean'
              ? actual.noiseSuppression
              : undefined,
          autoGainControl:
            typeof actual.autoGainControl === 'boolean'
              ? actual.autoGainControl
              : undefined,
          deviceLabel: rawTrack.label || undefined,
        };
        setAppliedConstraints(report);
        reportAudioState(false, report);
      }

      setMuted(false);
      await ensureWakeLock();

      if (signalingRef.current?.isOpen()) {
        signalingRef.current.send({
          type: 'peer:device-info',
          device: detectDeviceInfo(isTestMode),
        });
        signalingRef.current.send({ type: 'webrtc:request-offer' });
        setStage('connecting');
      } else {
        setStage('error');
        setErrorMsg('Waiting for signaling connection. Please retry.');
      }
    } catch (err) {
      stopMediaPipeline();
      setStage('ready');
      setErrorMsg(mapMicErrorMessage(err));
    }
  };

  const toggleMute = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    if (outgoingTrackRef.current) {
      outgoingTrackRef.current.enabled = !nextMuted;
    }
    if (rawMicStreamRef.current) {
      for (const t of rawMicStreamRef.current.getAudioTracks()) {
        t.enabled = !nextMuted;
      }
    }
    reportAudioState(nextMuted, appliedConstraints);
  };

  const handleDisconnect = () => {
    closePeerConnection();
    stopMediaPipeline();
    releaseWakeLock();
    signalingRef.current?.close();
    setExpiresAt(null);
    setStage('disconnected');
  };

  const handleSwitchMicrophone = async (deviceId: string) => {
    setSelectedMicId(deviceId);
    if (stage === 'streaming' || stage === 'connecting') {
      await startStreaming(deviceId);
    }
  };

  const isActive = stage === 'streaming' || stage === 'connecting';

  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#171B1E] dark:bg-[#0A0B0C] dark:text-[#F1F5F9] flex flex-col justify-between">
      {/* Compact sticky mobile top bar */}
      <header className="sticky top-0 z-20 bg-[#F7F5F0]/95 dark:bg-[#0A0B0C]/95 backdrop-blur-sm border-b border-[#E5E2DA] dark:border-[#1E2226] safe-pt px-4 pb-3 flex items-center justify-between gap-2">
        <MicLinkLogo size="sm" />
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1.5 text-xs font-medium whitespace-nowrap me-1">
            <span
              className={`w-2 h-2 rounded-full ${
                stage === 'streaming'
                  ? 'bg-[#16A34A] dark:bg-[#22C55E] animate-pulse'
                  : stage === 'connecting' || stage === 'requesting_mic'
                    ? 'bg-[#D97706]'
                    : stage === 'invalid' || stage === 'error'
                      ? 'bg-[#DC2626] dark:bg-[#EF4444]'
                      : 'bg-[#94A3B8] dark:bg-[#64748B]'
              }`}
            />
            <span
              className={
                stage === 'streaming'
                  ? 'text-[#15803D] dark:text-[#22C55E]'
                  : stage === 'invalid' || stage === 'error'
                    ? 'text-[#B91C1C] dark:text-[#FCA5A5]'
                    : 'text-[#525B63] dark:text-[#CBD5E1]'
              }
            >
              {stage === 'streaming'
                ? muted
                  ? t.meterMuted
                  : isTestMode
                    ? t.mobileTestOutput
                    : t.mobileLive
                : stage === 'connecting'
                  ? t.mobileConnecting
                  : stage === 'requesting_mic'
                    ? t.mobileAllowMic
                    : stage === 'validating'
                      ? '…'
                      : stage === 'invalid'
                        ? t.mobileUnavailable
                        : stage === 'disconnected'
                          ? t.mobileDisconnectedTitle
                          : desktopOnline
                            ? t.mobileReady
                            : t.mobileWaitingPc}
            </span>
          </div>
          <button
            type="button"
            onClick={toggleLang}
            aria-label={t.langToggleAria}
            className="h-8 px-2.5 rounded-lg border border-[#E5E2DA] bg-white text-[#171B1E] hover:bg-[#ECE8DF] dark:border-[#2A3036] dark:bg-[#121416] dark:text-[#E2E8F0] dark:hover:bg-[#181B1F] text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {t.langToggle}
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? t.lightModeAria : t.darkModeAria}
            className="w-8 h-8 rounded-lg border border-[#E5E2DA] bg-white text-[#525B63] hover:text-[#171B1E] hover:bg-[#ECE8DF] dark:border-[#2A3036] dark:bg-[#121416] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] dark:hover:bg-[#181B1F] flex items-center justify-center transition-colors shrink-0 cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Main stretch zone */}
      <main className="flex-1 w-full max-w-md mx-auto px-5 py-6 flex flex-col justify-center gap-6">
        {isTestMode && (
          <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-lg bg-[#ECFDF5] border border-[#A7F3D0] text-[#065F46] dark:bg-[#121C16] dark:border-[#22C55E]/35 text-xs dark:text-[#86EFAC]">
            <FlaskConical className="w-4 h-4 shrink-0 mt-0.5 text-[#15803D] dark:text-[#22C55E]" />
            <span>{t.mobileTestBanner}</span>
          </div>
        )}

        {stage === 'validating' && (
          <div className="text-center space-y-2 py-12">
            <p className="text-sm font-medium text-[#171B1E] dark:text-[#F1F5F9]">
              {t.mobileValidating}
            </p>
            <p className="text-xs font-mono text-[#64748B]" dir="ltr">
              {sessionId}
            </p>
          </div>
        )}

        {stage === 'invalid' && (
          <div className="text-center space-y-4 py-10">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-[#FEE2E2] border border-[#FECACA] dark:bg-[#1F1213] dark:border-[#7F1D1D] flex items-center justify-center">
              <ShieldAlert className="w-6 h-6 text-[#DC2626] dark:text-[#EF4444]" />
            </div>
            <div className="space-y-2">
              <h1 className="text-lg font-semibold text-[#171B1E] dark:text-[#F1F5F9]">
                {errorCode === 'EXPIRED'
                  ? t.mobileExpiredTitle
                  : errorCode === 'OCCUPIED'
                    ? t.mobileOccupiedTitle
                    : errorCode === 'ENDED'
                      ? t.mobileEndedTitle
                      : t.mobileInvalidTitle}
              </h1>
              <p className="text-xs text-[#525B63] dark:text-[#94A3B8] leading-relaxed">
                {errorCode === 'OCCUPIED' ? t.mobileOccupiedText : errorMsg}
              </p>
            </div>
          </div>
        )}

        {stage === 'disconnected' && (
          <div className="text-center space-y-4 py-10">
            <h1 className="text-lg font-semibold text-[#171B1E] dark:text-[#F1F5F9]">
              {t.mobileDisconnectedTitle}
            </h1>
            <p className="text-xs text-[#525B63] dark:text-[#94A3B8] leading-relaxed">
              {t.mobileDisconnectedText}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-5 py-3 rounded-xl bg-white border border-[#E5E2DA] text-[#171B1E] hover:bg-[#ECE8DF] dark:bg-[#181B1F] dark:border-[#2A3036] dark:hover:bg-[#22262B] text-xs font-semibold dark:text-[#F1F5F9] min-h-[44px] cursor-pointer"
            >
              {t.mobileReconnect}
            </button>
          </div>
        )}

        {(stage === 'ready' ||
          stage === 'requesting_mic' ||
          stage === 'connecting' ||
          stage === 'streaming' ||
          stage === 'error') && (
          <>
            {errorMsg && (
              <div
                role="alert"
                className="flex items-start gap-2.5 px-3.5 py-3 rounded-lg bg-[#FEE2E2] border border-[#FECACA] text-[#991B1B] dark:bg-[#1F1213] dark:border-[#7F1D1D] text-xs dark:text-[#FCA5A5] leading-relaxed"
              >
                <AlertTriangle className="w-4 h-4 text-[#DC2626] dark:text-[#EF4444] shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Audio level & waveform meter */}
            <div className="rounded-xl bg-white border border-[#E5E2DA] dark:bg-[#121416] dark:border-[#1E2226] p-5 shadow-sm dark:shadow-none">
              <AudioMeter
                stream={activeStream}
                muted={muted}
                compact
                label={
                  isTestMode
                    ? t.mobileTestOutput
                    : activeStream
                      ? t.mobileMicLevel
                      : t.mobileWaitingStart
                }
              />
            </div>

            {/* Clean connection status line */}
            <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-xs text-[#525B63] dark:text-[#94A3B8]">
              <span className="font-mono tabular-nums" dir="ltr">
                {t.session} {sessionId}
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  stage === 'streaming' && !muted
                    ? metrics?.qualityLabel === 'Poor'
                      ? 'text-[#B91C1C] dark:text-[#FCA5A5]'
                      : 'text-[#15803D] dark:text-[#22C55E] font-medium'
                    : 'text-[#525B63] dark:text-[#94A3B8]'
                }
              >
                {stage === 'streaming'
                  ? muted
                    ? t.mobileLiveMuted
                    : metrics?.qualityLabel === 'Excellent' ||
                        metrics?.qualityLabel === 'Good'
                      ? t.mobileLiveGood
                      : metrics?.qualityLabel === 'Fair'
                        ? t.mobileLiveFair
                        : metrics?.qualityLabel === 'Poor'
                          ? t.mobileLiveWeak
                          : t.mobileLive
                  : stage === 'connecting' || stage === 'requesting_mic'
                    ? t.mobileConnecting
                    : desktopOnline
                      ? t.mobileReady
                      : t.mobileWaitingPc}
              </span>
              {showCountdown && countdownText !== '—' && (
                <>
                  <span
                    className="hidden sm:inline text-[#C8C3B7] dark:text-[#334155]"
                    aria-hidden="true"
                  >
                    ·
                  </span>
                  <span className="w-full sm:w-auto text-center font-mono tabular-nums text-[#525B63] dark:text-[#94A3B8]">
                    {t.expiresIn} <span dir="ltr">{countdownText}</span>
                  </span>
                </>
              )}
            </div>

            {/* Input microphone selector (hidden in test mode or single unlabeled) */}
            {!isTestMode && inputDevices.length > 1 && (
              <div className="space-y-1.5">
                <label
                  htmlFor="mobile-mic-select"
                  className="block text-xs text-[#525B63] dark:text-[#94A3B8]"
                >
                  {t.mobileInputMic}
                </label>
                <select
                  id="mobile-mic-select"
                  value={selectedMicId}
                  onChange={(e) => void handleSwitchMicrophone(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white border border-[#E5E2DA] text-[#171B1E] dark:bg-[#121416] dark:border-[#1E2226] text-sm dark:text-[#F1F5F9] focus:border-[#16A34A] dark:focus:border-[#22C55E] focus:outline-none"
                >
                  {inputDevices.map((d, idx) => (
                    <option key={d.deviceId || idx} value={d.deviceId}>
                      {d.label || `${t.mobileInputMic} ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Honest mobile background / Wake Lock note */}
            <div className="space-y-2 text-[11px] text-[#525B63] dark:text-[#94A3B8] leading-relaxed px-1">
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5">
                  <Sun className="w-3.5 h-3.5 text-[#B45309] dark:text-[#D97706]" />
                  {t.mobileKeepAwakeLabel}{' '}
                  <strong className="text-[#171B1E] dark:text-[#E2E8F0] font-medium">
                    {!wakeLockAvailable
                      ? t.mobileAwakeUnavailable
                      : wakeLockActive
                        ? t.mobileAwakeActive
                        : t.mobileAwakeInactive}
                  </strong>
                </span>
                {wakeLockAvailable && isActive && !wakeLockActive && (
                  <button
                    type="button"
                    onClick={() => void ensureWakeLock()}
                    className="text-[#15803D] dark:text-[#22C55E] underline cursor-pointer"
                  >
                    {t.mobileKeepAwakeBtn}
                  </button>
                )}
              </div>
              <p className="text-[#64748B]">{t.mobileStayOpenNote}</p>
            </div>
          </>
        )}
      </main>

      {/* Bottom Thumb-Zone Primary Actions */}
      {(stage === 'ready' ||
        stage === 'requesting_mic' ||
        stage === 'connecting' ||
        stage === 'streaming' ||
        stage === 'error') && (
        <footer className="w-full max-w-md mx-auto px-5 pt-4 safe-pb border-t border-[#E5E2DA] dark:border-[#1E2226] bg-[#F7F5F0] dark:bg-[#0A0B0C] space-y-3">
          {!isActive ? (
            <button
              type="button"
              onClick={() => void startStreaming()}
              disabled={stage === 'requesting_mic' || signalingStatus === 'connecting'}
              className="w-full min-h-[56px] rounded-2xl bg-[#16A34A] text-white hover:bg-[#15803D] dark:bg-[#22C55E] dark:text-[#05140A] dark:hover:bg-[#16A34A] text-base font-semibold flex items-center justify-center gap-2.5 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-60"
            >
              <Mic className="w-5 h-5" />
              {stage === 'requesting_mic'
                ? t.mobileRequestingBtn
                : isTestMode
                  ? t.mobileStartTestBtn
                  : t.mobileActivateBtn}
            </button>
          ) : (
            <div className="grid grid-cols-3 gap-3">
              <button
                type="button"
                onClick={toggleMute}
                className={`col-span-2 min-h-[56px] rounded-2xl text-base font-semibold flex items-center justify-center gap-2.5 active:scale-[0.98] transition-transform cursor-pointer ${
                  muted
                    ? 'bg-[#D97706] text-white dark:text-[#0A0B0C]'
                    : 'bg-[#16A34A] text-white dark:bg-[#22C55E] dark:text-[#05140A]'
                }`}
              >
                {muted ? (
                  <>
                    <MicOff className="w-5 h-5" />
                    {t.mobileUnmuteBtn}
                  </>
                ) : (
                  <>
                    <Mic className="w-5 h-5" />
                    {t.mobileMuteBtn}
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleDisconnect}
                aria-label={t.mobileEndAria}
                className="min-h-[56px] rounded-2xl bg-[#FEE2E2] border border-[#FECACA] text-[#B91C1C] dark:bg-[#1F1213] dark:border-[#7F1D1D] dark:text-[#FCA5A5] text-sm font-semibold flex items-center justify-center gap-1.5 active:scale-[0.98] transition-transform cursor-pointer"
              >
                <PhoneOff className="w-4 h-4" />
                {t.mobileEndBtn}
              </button>
            </div>
          )}
        </footer>
      )}

      <AppFooter variant="mobile" />
    </div>
  );
}
