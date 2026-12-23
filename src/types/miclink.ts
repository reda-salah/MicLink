export type PeerRole = 'desktop' | 'mobile';

export type SessionLifecycleState =
  | 'idle'
  | 'waiting'
  | 'peer_joined'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'expired'
  | 'ended'
  | 'error';

export interface MicSessionResponse {
  sessionId: string;
  mobileToken: string;
  desktopToken: string;
  createdAt: string;
  expiresAt: string;
  ttlMinutes: number;
  connectUrl: string;
  publicUrlConfigured: boolean;
}

export interface SessionValidationResponse {
  valid: boolean;
  sessionId: string;
  createdAt?: string;
  expiresAt?: string;
  desktopConnected: boolean;
  mobileOccupied: boolean;
  error?: string;
  code?: 'NOT_FOUND' | 'EXPIRED' | 'INVALID_TOKEN' | 'OCCUPIED' | 'ENDED';
}

export interface IceConfigResponse {
  iceServers: RTCIceServer[];
  turnConfigured: boolean;
  stunCount: number;
  turnCount: number;
  warning: string | null;
}

export interface RuntimeInfoResponse {
  publicBaseUrl: string | null;
  hasConfiguredPublicUrl: boolean;
  sessionStoreMode: 'in-memory-single-instance' | 'firebase-rtdb';
  defaultTtlMinutes: number;
  activeSessionsCount: number;
  isHttps: boolean;
}

export interface AudioProcessingSettings {
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  inputGain: number; // 0.5 to 2.0 (1.0 = 0 dB unity)
  preferOpusLowLatency: boolean;
}

export interface AppliedAudioConstraintsReport {
  sampleRate?: number;
  channelCount?: number;
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  deviceLabel?: string;
  latencyMs?: number;
}

export interface PeerDeviceInfo {
  name: string;
  platform: string;
  browser: string;
  isSimulated?: boolean;
}

export interface WebRTCMetrics {
  rttMs: number | null; // measured via candidate-pair currentRoundTripTime
  jitterMs: number | null; // measured via inbound-rtp jitter
  packetLossPct: number | null; // measured delta packetsLost / (packetsReceived + packetsLost)
  bitrateKbps: number | null; // measured delta bytesReceived
  codec: string | null; // e.g., "opus/48000"
  sampleRate: number | null;
  candidateType: string | null; // e.g., "host", "srflx", "relay"
  qualityLabel: 'Excellent' | 'Good' | 'Fair' | 'Poor' | 'Measuring';
  lastUpdated: number;
}

export type SignalingMessage =
  | { type: 'session:state'; desktopConnected: boolean; mobileConnected: boolean; mobileDevice?: PeerDeviceInfo | null; expiresAt: string }
  | { type: 'peer:joined'; role: PeerRole; device?: PeerDeviceInfo }
  | { type: 'peer:left'; role: PeerRole; reason?: string }
  | { type: 'session:ended'; reason: string }
  | { type: 'session:expired' }
  | { type: 'webrtc:offer'; sdp: RTCSessionDescriptionInit }
  | { type: 'webrtc:answer'; sdp: RTCSessionDescriptionInit }
  | { type: 'webrtc:ice-candidate'; candidate: RTCIceCandidateInit }
  | { type: 'webrtc:request-offer' }
  | { type: 'peer:audio-settings'; settings: AudioProcessingSettings }
  | { type: 'peer:audio-state'; muted: boolean; isTestTone?: boolean; constraints?: AppliedAudioConstraintsReport; inputGainSupported?: boolean }
  | { type: 'peer:device-info'; device: PeerDeviceInfo }
  | { type: 'error'; message: string; code?: string };

export interface AudioLevelSnapshot {
  rms: number; // 0..1
  peak: number; // 0..1
  dbfs: number; // -60..0
  clipping: boolean;
}

export interface SinkCompatibilityInfo {
  supported: boolean;
  reason?: string;
}

export interface DesktopDriverStatus {
  platform: string;
  driverInstalled: boolean;
  deviceName: string | null;
  detail: string;
}

export interface MicLinkDesktopBridge {
  isDesktopApp: boolean;
  getAppInfo: () => Promise<{
    isDesktopApp: boolean;
    version: string;
    platform: string;
    serverUrl: string;
  }>;
  checkDriverStatus: () => Promise<DesktopDriverStatus>;
  openSoundSettings: () => Promise<boolean>;
}

declare global {
  interface Window {
    miclinkDesktop?: MicLinkDesktopBridge;
  }
}
