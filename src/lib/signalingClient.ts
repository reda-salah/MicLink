import {
  child,
  get,
  onChildAdded,
  onDisconnect,
  onValue,
  push,
  ref,
  remove,
  runTransaction,
  set,
  update,
  type Database,
  type DatabaseReference,
} from 'firebase/database';
import type {
  AppliedAudioConstraintsReport,
  AudioProcessingSettings,
  PeerDeviceInfo,
  PeerRole,
  SignalingMessage,
} from '../types/miclink.ts';
import {
  buildRoomPath,
  isValidRoomId,
  isValidRoomSecret,
  normalizeRoomId,
} from './api.ts';
import { ensureAnonymousAuth, getFirebaseDatabase } from './firebase.ts';

export type SignalingStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed' | 'error';

export interface SignalingClientOptions {
  sessionId: string;
  role: PeerRole;
  token: string;
  secret?: string;
  onMessage: (message: SignalingMessage) => void;
  onStatusChange: (status: SignalingStatus, detail?: string) => void;
  maxReconnectAttempts?: number;
}

interface StoredMeta {
  hostUid?: string;
  expiresAt?: number;
  ended?: boolean;
  endedReason?: string | null;
}

interface StoredSdpPayload {
  sdp?: RTCSessionDescriptionInit;
  at?: number;
}

interface StoredMobileNode {
  online?: boolean;
  uid?: string;
  clientId?: string;
  device?: PeerDeviceInfo;
  audioState?: {
    muted?: boolean;
    isTestTone?: boolean;
    constraints?: AppliedAudioConstraintsReport;
    inputGainSupported?: boolean;
  };
  updatedAt?: number;
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function sanitizeDeviceInfo(raw: unknown): PeerDeviceInfo {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    name: sanitizeText(input.name, 64) || 'Mobile Device',
    platform: sanitizeText(input.platform, 32) || 'Unknown',
    browser: sanitizeText(input.browser, 32) || 'Browser',
    isSimulated: Boolean(input.isSimulated),
  };
}

function isValidSdp(value: unknown): value is RTCSessionDescriptionInit {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.type === 'offer' || candidate.type === 'answer') &&
    typeof candidate.sdp === 'string' &&
    candidate.sdp.length > 0
  );
}

function stripUndefined<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

function sanitizeIceCandidate(value: unknown): RTCIceCandidateInit | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.candidate !== 'string') return null;
  const clean: RTCIceCandidateInit = { candidate: raw.candidate };
  if (typeof raw.sdpMid === 'string' || raw.sdpMid === null) {
    clean.sdpMid = raw.sdpMid;
  }
  if (typeof raw.sdpMLineIndex === 'number' || raw.sdpMLineIndex === null) {
    clean.sdpMLineIndex = raw.sdpMLineIndex;
  }
  if (typeof raw.usernameFragment === 'string' || raw.usernameFragment === null) {
    clean.usernameFragment = raw.usernameFragment;
  }
  return clean;
}

function generateClientId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

let nonceCounter = 0;
function nextNonce(): number {
  nonceCounter += 1;
  return Date.now() * 1000 + (nonceCounter % 1000);
}

export class SignalingClient {
  private readonly options: SignalingClientOptions;
  private readonly roomId: string;
  private readonly roomSecret: string;
  private readonly clientId: string;

  private db: Database | null = null;
  private roomRef: DatabaseReference | null = null;
  private authUid: string | null = null;
  private unsubscribers: Array<() => void> = [];
  private expiryTimer: number | null = null;

  private closedByUser = false;
  private connected = false;
  private readyForSending = false;
  private sawMetaOnce = false;
  private initialRequestOfferHandled = false;
  private initialOfferHandled = false;
  private lastOfferNonce = 0;
  private lastAnswerNonce = 0;
  private initialAnswerHandled = false;
  private initialKickedAt: number | null = null;
  private lastPeerOnline: boolean | null = null;
  private lastDeviceJson = '';
  private lastAudioStateJson = '';
  private seenCandidateKeys = new Set<string>();

  constructor(options: SignalingClientOptions) {
    this.options = options;
    this.roomId = normalizeRoomId(options.sessionId);
    this.roomSecret = options.secret || options.token;
    this.clientId = generateClientId();
  }

  public connect(): void {
    if (this.closedByUser) return;
    if (!isValidRoomId(this.roomId)) {
      this.closedByUser = true;
      this.options.onStatusChange('error', 'Invalid session ID.');
      return;
    }
    if (!isValidRoomSecret(this.roomSecret)) {
      this.closedByUser = true;
      this.options.onStatusChange('error', 'Invalid session token.');
      return;
    }

    this.options.onStatusChange('connecting');
    void this.attach();
  }

  private async attach(): Promise<void> {
    if (this.closedByUser) return;

    try {
      const user = await ensureAnonymousAuth();
      if (this.closedByUser) return;

      const db = getFirebaseDatabase();
      this.authUid = user.uid;
      this.db = db;
      this.roomRef = ref(db, buildRoomPath(this.roomId, this.roomSecret));

      const initialSnap = await get(this.roomRef);
      if (this.closedByUser) return;

      const roomVal = (initialSnap.val() || null) as Record<string, unknown> | null;
      const meta = (roomVal?.meta || null) as StoredMeta | null;

      if (!meta || meta.ended) {
        this.terminateWithMessage(
          { type: 'session:ended', reason: meta?.endedReason || 'Session not found or ended.' },
          'Session not found or ended.'
        );
        return;
      }

      if (typeof meta.expiresAt === 'number' && Date.now() >= meta.expiresAt) {
        if (this.options.role === 'desktop' && meta.hostUid === user.uid) {
          await remove(this.roomRef).catch(() => {});
        }
        this.terminateWithMessage({ type: 'session:expired' }, 'Session expired.');
        return;
      }

      if (this.options.role === 'desktop' && meta.hostUid !== user.uid) {
        this.terminateWithMessage(
          { type: 'error', code: 'UNAUTHORIZED', message: 'Unauthorized desktop host.' },
          'Unauthorized desktop host.'
        );
        return;
      }

      this.sawMetaOnce = true;
      this.scheduleExpiry(meta.expiresAt);

      if (this.options.role === 'mobile') {
        const mobileRef = child(this.roomRef, 'mobile');
        const claim = await runTransaction(mobileRef, (current: StoredMobileNode | null) => {
          if (current && current.online && current.uid && current.uid !== user.uid) {
            return; // Abort: slot already occupied by another mobile user
          }
          if (current && current.online && current.clientId && current.clientId !== this.clientId) {
            return; // Abort: slot already occupied by another tab
          }
          return {
            online: true,
            uid: user.uid,
            clientId: this.clientId,
            device: current?.device ?? null,
            audioState: current?.audioState ?? null,
            updatedAt: Date.now(),
          };
        });

        if (this.closedByUser) return;
        if (!claim.committed) {
          this.terminateWithMessage(
            {
              type: 'error',
              code: 'OCCUPIED',
              message: 'Another mobile microphone is already connected to this session.',
            },
            'Session occupied.'
          );
          return;
        }

        this.initialKickedAt =
          typeof roomVal?.kickedAt === 'number' ? roomVal.kickedAt : null;

        await onDisconnect(mobileRef).remove().catch(() => {});
      } else {
        // Desktop host owns the room and removes it automatically on disconnect
        await onDisconnect(this.roomRef).remove().catch(() => {});
        await set(child(this.roomRef, 'desktop'), {
          online: true,
          updatedAt: Date.now(),
        });
      }

      if (this.closedByUser) return;

      const desktopNode = roomVal?.desktop as { online?: boolean } | undefined;
      const mobileNode = roomVal?.mobile as StoredMobileNode | undefined;

      this.lastPeerOnline =
        this.options.role === 'desktop'
          ? Boolean(mobileNode?.online)
          : Boolean(desktopNode?.online);

      this.subscribeToConnectionState();
      this.subscribeToMeta();

      if (this.options.role === 'desktop') {
        this.subscribeAsDesktop();
      } else {
        this.subscribeAsMobile();
      }

      this.readyForSending = true;
      this.connected = true;
      this.options.onStatusChange('open');

      this.options.onMessage({
        type: 'session:state',
        desktopConnected:
          this.options.role === 'desktop' ? true : Boolean(desktopNode?.online),
        mobileConnected:
          this.options.role === 'mobile' ? true : Boolean(mobileNode?.online),
        mobileDevice: mobileNode?.device ?? null,
        expiresAt:
          typeof meta.expiresAt === 'number'
            ? new Date(meta.expiresAt).toISOString()
            : new Date(Date.now() + 60 * 60_000).toISOString(),
      });
    } catch (err) {
      if (this.closedByUser) return;
      this.options.onStatusChange(
        'error',
        err instanceof Error ? err.message : 'Unable to connect to Firebase signaling.'
      );
    }
  }

  private subscribeToConnectionState(): void {
    if (!this.db || !this.roomRef) return;
    const connectedRef = ref(this.db, '.info/connected');
    let hasConnectedOnce = false;

    const unsub = onValue(connectedRef, (snap) => {
      if (this.closedByUser) return;
      const isOnline = Boolean(snap.val());

      if (isOnline) {
        hasConnectedOnce = true;
        this.connected = true;
        if (this.roomRef && this.authUid) {
          if (this.options.role === 'desktop') {
            void onDisconnect(this.roomRef).remove().catch(() => {});
            void update(child(this.roomRef, 'desktop'), {
              online: true,
              updatedAt: Date.now(),
            }).catch(() => {});
          } else {
            const mobileRef = child(this.roomRef, 'mobile');
            void update(mobileRef, {
              online: true,
              uid: this.authUid,
              clientId: this.clientId,
              updatedAt: Date.now(),
            }).catch(() => {});
            void onDisconnect(mobileRef).remove().catch(() => {});
          }
        }
        if (this.readyForSending) {
          this.options.onStatusChange('open');
        }
      } else if (hasConnectedOnce && this.readyForSending) {
        this.connected = false;
        this.options.onStatusChange('reconnecting', 'Reconnecting to signaling…');
      }
    });

    this.unsubscribers.push(unsub);
  }

  private subscribeToMeta(): void {
    if (!this.roomRef) return;
    const metaRef = child(this.roomRef, 'meta');
    const unsub = onValue(
      metaRef,
      (snap) => {
        if (this.closedByUser) return;
        const meta = (snap.val() || null) as StoredMeta | null;

        if (!meta) {
          if (this.sawMetaOnce) {
            this.terminateWithMessage(
              { type: 'session:ended', reason: 'The session was closed by the desktop host.' },
              'Session ended.'
            );
          }
          return;
        }

        this.sawMetaOnce = true;
        this.scheduleExpiry(meta.expiresAt);

        if (meta.ended) {
          this.terminateWithMessage(
            { type: 'session:ended', reason: meta.endedReason || 'Session ended by desktop host.' },
            'Session ended.'
          );
          return;
        }

        if (typeof meta.expiresAt === 'number' && Date.now() >= meta.expiresAt) {
          this.terminateWithMessage({ type: 'session:expired' }, 'Session expired.');
        }
      },
      () => {
        if (this.closedByUser) return;
        this.terminateWithMessage(
          { type: 'session:ended', reason: 'The session was closed or expired.' },
          'Session ended.'
        );
      }
    );

    this.unsubscribers.push(unsub);
  }

  private subscribeAsDesktop(): void {
    if (!this.roomRef) return;

    const mobileOnlineRef = child(this.roomRef, 'mobile/online');
    this.unsubscribers.push(
      onValue(mobileOnlineRef, (snap) => {
        if (this.closedByUser) return;
        const isOnline = Boolean(snap.val());
        if (this.lastPeerOnline === isOnline) return;
        this.lastPeerOnline = isOnline;
        if (isOnline) {
          this.options.onMessage({ type: 'peer:joined', role: 'mobile' });
        } else {
          this.lastDeviceJson = '';
          this.lastAudioStateJson = '';
          this.options.onMessage({
            type: 'peer:left',
            role: 'mobile',
            reason: 'Mobile disconnected',
          });
        }
      })
    );

    const mobileDeviceRef = child(this.roomRef, 'mobile/device');
    this.unsubscribers.push(
      onValue(mobileDeviceRef, (snap) => {
        if (this.closedByUser) return;
        const raw = snap.val();
        if (!raw) return;
        const device = sanitizeDeviceInfo(raw);
        const key = JSON.stringify(device);
        if (key === this.lastDeviceJson) return;
        this.lastDeviceJson = key;
        this.options.onMessage({ type: 'peer:device-info', device });
      })
    );

    const mobileAudioStateRef = child(this.roomRef, 'mobile/audioState');
    this.unsubscribers.push(
      onValue(mobileAudioStateRef, (snap) => {
        if (this.closedByUser) return;
        const raw = snap.val() as StoredMobileNode['audioState'] | null;
        if (!raw || typeof raw.muted !== 'boolean') return;
        const key = JSON.stringify(raw);
        if (key === this.lastAudioStateJson) return;
        this.lastAudioStateJson = key;
        this.options.onMessage({
          type: 'peer:audio-state',
          muted: raw.muted,
          isTestTone: typeof raw.isTestTone === 'boolean' ? raw.isTestTone : undefined,
          constraints: raw.constraints,
          inputGainSupported:
            typeof raw.inputGainSupported === 'boolean' ? raw.inputGainSupported : undefined,
        });
      })
    );

    const requestOfferRef = child(this.roomRef, 'requestOfferAt');
    this.unsubscribers.push(
      onValue(requestOfferRef, (snap) => {
        if (this.closedByUser) return;
        const value = snap.val();
        if (!this.initialRequestOfferHandled) {
          this.initialRequestOfferHandled = true;
          return;
        }
        if (typeof value === 'number' && this.roomRef) {
          // Host clears its own previous offer & candidates before negotiating anew
          void update(this.roomRef, {
            offer: null,
            desktopCandidates: null,
          })
            .catch(() => {})
            .finally(() => {
              if (!this.closedByUser) {
                this.options.onMessage({ type: 'webrtc:request-offer' });
              }
            });
        }
      })
    );

    const answerRef = child(this.roomRef, 'answer');
    this.unsubscribers.push(
      onValue(answerRef, (snap) => {
        if (this.closedByUser) return;
        const payload = snap.val() as StoredSdpPayload | null;
        if (!this.initialAnswerHandled) {
          this.initialAnswerHandled = true;
          if (typeof payload?.at === 'number') {
            this.lastAnswerNonce = payload.at;
          }
          return;
        }
        if (!payload || !isValidSdp(payload.sdp)) return;
        const nonce = typeof payload.at === 'number' ? payload.at : nextNonce();
        if (nonce === this.lastAnswerNonce) return;
        this.lastAnswerNonce = nonce;
        this.options.onMessage({ type: 'webrtc:answer', sdp: payload.sdp });
      })
    );

    const mobileCandidatesRef = child(this.roomRef, 'mobileCandidates');
    this.unsubscribers.push(
      onChildAdded(mobileCandidatesRef, (snap) => {
        if (this.closedByUser) return;
        const key = snap.key;
        if (key && this.seenCandidateKeys.has(`m:${key}`)) return;
        if (key) this.seenCandidateKeys.add(`m:${key}`);
        const candidate = sanitizeIceCandidate(snap.val());
        if (candidate) {
          this.options.onMessage({ type: 'webrtc:ice-candidate', candidate });
        }
      })
    );
  }

  private subscribeAsMobile(): void {
    if (!this.roomRef) return;

    const desktopOnlineRef = child(this.roomRef, 'desktop/online');
    this.unsubscribers.push(
      onValue(desktopOnlineRef, (snap) => {
        if (this.closedByUser) return;
        const isOnline = Boolean(snap.val());
        if (this.lastPeerOnline === isOnline) return;
        this.lastPeerOnline = isOnline;
        if (isOnline) {
          this.options.onMessage({ type: 'peer:joined', role: 'desktop' });
        } else {
          this.options.onMessage({
            type: 'peer:left',
            role: 'desktop',
            reason: 'Desktop disconnected',
          });
        }
      })
    );

    const kickedAtRef = child(this.roomRef, 'kickedAt');
    this.unsubscribers.push(
      onValue(kickedAtRef, (snap) => {
        if (this.closedByUser) return;
        const value = snap.val();
        if (typeof value !== 'number') return;
        if (this.initialKickedAt === null) {
          this.initialKickedAt = value;
          return;
        }
        if (value !== this.initialKickedAt) {
          this.terminateWithMessage(
            { type: 'session:ended', reason: 'Disconnected by desktop host.' },
            'Disconnected by host.'
          );
        }
      })
    );

    const offerRef = child(this.roomRef, 'offer');
    this.unsubscribers.push(
      onValue(offerRef, (snap) => {
        if (this.closedByUser) return;
        const payload = snap.val() as StoredSdpPayload | null;
        if (!this.initialOfferHandled) {
          this.initialOfferHandled = true;
          if (typeof payload?.at === 'number') {
            this.lastOfferNonce = payload.at;
          }
          return;
        }
        if (!payload || !isValidSdp(payload.sdp)) return;
        const nonce = typeof payload.at === 'number' ? payload.at : nextNonce();
        if (nonce === this.lastOfferNonce) return;
        this.lastOfferNonce = nonce;
        this.options.onMessage({ type: 'webrtc:offer', sdp: payload.sdp });
      })
    );

    const settingsRef = child(this.roomRef, 'audioSettings');
    this.unsubscribers.push(
      onValue(settingsRef, (snap) => {
        if (this.closedByUser) return;
        const raw = snap.val() as AudioProcessingSettings | null;
        if (raw && typeof raw === 'object') {
          this.options.onMessage({ type: 'peer:audio-settings', settings: raw });
        }
      })
    );

    const desktopCandidatesRef = child(this.roomRef, 'desktopCandidates');
    this.unsubscribers.push(
      onChildAdded(desktopCandidatesRef, (snap) => {
        if (this.closedByUser) return;
        const key = snap.key;
        if (key && this.seenCandidateKeys.has(`d:${key}`)) return;
        if (key) this.seenCandidateKeys.add(`d:${key}`);
        const candidate = sanitizeIceCandidate(snap.val());
        if (candidate) {
          this.options.onMessage({ type: 'webrtc:ice-candidate', candidate });
        }
      })
    );
  }

  public send(message: SignalingMessage): boolean {
    if (this.closedByUser || !this.roomRef || !this.readyForSending) {
      return false;
    }

    try {
      switch (message.type) {
        case 'webrtc:request-offer':
          if (this.options.role !== 'mobile') return false;
          // Mobile only clears its own nodes; host clears offer & desktopCandidates
          void update(this.roomRef, {
            answer: null,
            mobileCandidates: null,
            requestOfferAt: nextNonce(),
          }).catch(() => {});
          return true;

        case 'webrtc:offer':
          if (this.options.role !== 'desktop') return false;
          void set(child(this.roomRef, 'offer'), {
            sdp: stripUndefined(message.sdp),
            at: nextNonce(),
          }).catch(() => {});
          return true;

        case 'webrtc:answer':
          if (this.options.role !== 'mobile') return false;
          void set(child(this.roomRef, 'answer'), {
            sdp: stripUndefined(message.sdp),
            at: nextNonce(),
          }).catch(() => {});
          return true;

        case 'webrtc:ice-candidate': {
          const clean = sanitizeIceCandidate(message.candidate);
          if (!clean) return false;
          const bucket =
            this.options.role === 'desktop' ? 'desktopCandidates' : 'mobileCandidates';
          void push(child(this.roomRef, bucket), clean).catch(() => {});
          return true;
        }

        case 'peer:audio-settings':
          if (this.options.role !== 'desktop') return false;
          void set(
            child(this.roomRef, 'audioSettings'),
            stripUndefined(message.settings)
          ).catch(() => {});
          return true;

        case 'peer:device-info':
          if (this.options.role !== 'mobile') return false;
          void set(
            child(this.roomRef, 'mobile/device'),
            sanitizeDeviceInfo(message.device)
          ).catch(() => {});
          return true;

        case 'peer:audio-state':
          if (this.options.role !== 'mobile') return false;
          void set(child(this.roomRef, 'mobile/audioState'), {
            muted: Boolean(message.muted),
            isTestTone: Boolean(message.isTestTone),
            constraints: message.constraints ? stripUndefined(message.constraints) : null,
            inputGainSupported:
              typeof message.inputGainSupported === 'boolean'
                ? message.inputGainSupported
                : true,
          }).catch(() => {});
          return true;

        default:
          return false;
      }
    } catch {
      return false;
    }
  }

  public isOpen(): boolean {
    return !this.closedByUser && this.readyForSending && this.connected;
  }

  public close(): void {
    if (this.closedByUser) return;
    this.closedByUser = true;
    this.connected = false;
    this.readyForSending = false;
    this.cleanupListeners();

    if (this.roomRef) {
      if (this.options.role === 'mobile') {
        const mobileRef = child(this.roomRef, 'mobile');
        void onDisconnect(mobileRef).cancel().catch(() => {});
        void remove(mobileRef).catch(() => {});
      } else {
        void update(child(this.roomRef, 'desktop'), {
          online: false,
          updatedAt: Date.now(),
        }).catch(() => {});
      }
    }

    this.options.onStatusChange('closed');
  }

  private terminateWithMessage(message: SignalingMessage, statusDetail: string): void {
    if (this.closedByUser) return;
    this.closedByUser = true;
    this.connected = false;
    this.readyForSending = false;
    this.cleanupListeners();
    this.options.onMessage(message);
    this.options.onStatusChange('error', statusDetail);
  }

  private scheduleExpiry(expiresAt: number | undefined): void {
    if (this.expiryTimer !== null) {
      window.clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    if (typeof expiresAt !== 'number') return;
    const delayMs = expiresAt - Date.now();
    if (delayMs <= 0) return;

    this.expiryTimer = window.setTimeout(() => {
      if (this.closedByUser) return;
      if (this.options.role === 'desktop' && this.roomRef) {
        void remove(this.roomRef).catch(() => {});
      }
      this.terminateWithMessage({ type: 'session:expired' }, 'Session expired.');
    }, Math.min(delayMs, 2_147_483_647));
  }

  private cleanupListeners(): void {
    if (this.expiryTimer !== null) {
      window.clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    for (const unsub of this.unsubscribers) {
      try {
        unsub();
      } catch {
        // Ignore unsubscribe errors
      }
    }
    this.unsubscribers = [];
  }
}
