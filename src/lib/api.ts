import {
  get,
  onDisconnect,
  ref,
  remove,
  set,
  update,
} from 'firebase/database';
import type {
  IceConfigResponse,
  MicSessionResponse,
  RuntimeInfoResponse,
  SessionValidationResponse,
} from '../types/miclink.ts';
import { ensureAnonymousAuth, getFirebaseDatabase } from './firebase.ts';

const MIN_TTL_MINUTES = 5;
const MAX_TTL_MINUTES = 240;
const ROOM_ID_PATTERN = /^[A-Z0-9]{4,32}$/;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

interface LocalHostSession {
  desktopToken: string;
  secret: string;
}

// Tracks desktop host tokens and active path secrets in memory for this tab only
const localHostSessions = new Map<string, LocalHostSession>();

interface StoredRoomMeta {
  hostUid?: string;
  createdAt?: number;
  expiresAt?: number;
  ttlMinutes?: number;
  ended?: boolean;
  endedReason?: string | null;
}

interface StoredRoomSnapshot {
  meta?: StoredRoomMeta;
  desktop?: {
    online?: boolean;
  };
  mobile?: {
    online?: boolean;
    uid?: string;
  };
}

export function clampTtl(value: number): number {
  if (!Number.isFinite(value)) return 60;
  return Math.min(MAX_TTL_MINUTES, Math.max(MIN_TTL_MINUTES, Math.round(value)));
}

export function normalizeRoomId(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidRoomId(roomId: string): boolean {
  return ROOM_ID_PATTERN.test(roomId);
}

export function isValidRoomSecret(secret: string): boolean {
  return SECRET_PATTERN.test(secret);
}

export function buildRoomPath(roomId: string, secret: string): string {
  return `rooms/${roomId}/${secret}`;
}

export function safeTokenEqual(
  provided: string | undefined | null,
  expected: string | undefined | null
): boolean {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (provided.length === 0 || provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < provided.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function getDefaultTtlMinutes(): number {
  const raw = Number.parseInt(String(import.meta.env.VITE_SESSION_TTL_MINUTES || '60'), 10);
  return clampTtl(raw);
}

function getPublicBaseUrl(): string {
  const envUrl = String(import.meta.env.VITE_APP_URL || '').trim();
  if (envUrl) {
    try {
      const parsed = new URL(envUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Fall back to current origin
    }
  }
  return typeof window !== 'undefined' ? window.location.origin : '';
}

function generateRoomId(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let id = '';
  for (let i = 0; i < bytes.length; i += 1) {
    id += alphabet[bytes[i] % alphabet.length];
  }
  return id;
}

function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function buildConnectUrl(roomId: string, mobileToken: string): string {
  const origin = getPublicBaseUrl();
  return `${origin}/connect/${encodeURIComponent(roomId)}?token=${encodeURIComponent(mobileToken)}`;
}

function parseStunUrls(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => /^stuns?:/i.test(entry));
}

export async function fetchRuntimeInfo(): Promise<RuntimeInfoResponse> {
  const origin = getPublicBaseUrl();
  return {
    publicBaseUrl: origin || null,
    hasConfiguredPublicUrl: Boolean(origin),
    sessionStoreMode: 'firebase-rtdb',
    defaultTtlMinutes: getDefaultTtlMinutes(),
    activeSessionsCount: 0,
    isHttps: origin.startsWith('https://'),
  };
}

export async function fetchIceConfig(): Promise<IceConfigResponse> {
  const configuredStun = parseStunUrls(import.meta.env.VITE_STUN_URLS);
  const effectiveStun =
    configuredStun.length > 0
      ? configuredStun
      : [
          'stun:stun.l.google.com:19302',
          'stun:stun1.l.google.com:19302',
        ];

  return {
    iceServers: [{ urls: effectiveStun }],
    turnConfigured: false,
    stunCount: effectiveStun.length,
    turnCount: 0,
    warning:
      'Direct peer-to-peer mode uses public STUN servers. Connections work best when both devices share the same Wi-Fi network.',
  };
}

export async function createSession(ttlMinutes: number): Promise<MicSessionResponse> {
  const user = await ensureAnonymousAuth();
  const db = getFirebaseDatabase();
  const effectiveTtl = clampTtl(ttlMinutes);

  const roomId = generateRoomId();
  const desktopToken = generateToken();
  const mobileToken = generateToken();
  const createdAt = Date.now();
  const expiresAt = createdAt + effectiveTtl * 60_000;

  const roomRef = ref(db, buildRoomPath(roomId, mobileToken));
  await set(roomRef, {
    meta: {
      hostUid: user.uid,
      createdAt,
      expiresAt,
      ttlMinutes: effectiveTtl,
      ended: false,
    },
    desktop: {
      online: true,
      updatedAt: createdAt,
    },
  });

  // Automatically remove the room if the host disconnects before explicitly ending it
  await onDisconnect(roomRef).remove().catch(() => {});
  localHostSessions.set(roomId, { desktopToken, secret: mobileToken });

  return {
    sessionId: roomId,
    mobileToken,
    desktopToken,
    createdAt: new Date(createdAt).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
    ttlMinutes: effectiveTtl,
    connectUrl: buildConnectUrl(roomId, mobileToken),
    publicUrlConfigured: true,
  };
}

export async function validateSessionToken(
  sessionId: string,
  token: string
): Promise<SessionValidationResponse> {
  const roomId = normalizeRoomId(sessionId);
  if (!isValidRoomId(roomId)) {
    return {
      valid: false,
      sessionId: roomId,
      desktopConnected: false,
      mobileOccupied: false,
      code: 'NOT_FOUND',
      error: 'This session ID is not valid.',
    };
  }

  if (!isValidRoomSecret(token)) {
    return {
      valid: false,
      sessionId: roomId,
      desktopConnected: false,
      mobileOccupied: false,
      code: 'INVALID_TOKEN',
      error: 'Invalid or missing connection token in the URL.',
    };
  }

  const user = await ensureAnonymousAuth();
  const db = getFirebaseDatabase();

  let snapshot;
  try {
    snapshot = await get(ref(db, buildRoomPath(roomId, token)));
  } catch {
    return {
      valid: false,
      sessionId: roomId,
      desktopConnected: false,
      mobileOccupied: false,
      code: 'INVALID_TOKEN',
      error: 'Invalid or expired connection token. Scan the latest QR code on the desktop.',
    };
  }

  if (!snapshot.exists()) {
    return {
      valid: false,
      sessionId: roomId,
      desktopConnected: false,
      mobileOccupied: false,
      code: 'NOT_FOUND',
      error: 'This session does not exist or has already ended.',
    };
  }

  const room = (snapshot.val() || {}) as StoredRoomSnapshot;
  const meta = room.meta;
  if (!meta || meta.ended) {
    return {
      valid: false,
      sessionId: roomId,
      desktopConnected: false,
      mobileOccupied: false,
      code: 'ENDED',
      error: meta?.endedReason || 'This session has already ended.',
    };
  }

  if (typeof meta.expiresAt === 'number' && Date.now() >= meta.expiresAt) {
    return {
      valid: false,
      sessionId: roomId,
      desktopConnected: false,
      mobileOccupied: false,
      code: 'EXPIRED',
      error: 'This session has expired. Ask the desktop host to start a new session.',
    };
  }

  const mobileOccupied =
    Boolean(room.mobile?.online) && room.mobile?.uid !== user.uid;

  return {
    valid: true,
    sessionId: roomId,
    createdAt:
      typeof meta.createdAt === 'number' ? new Date(meta.createdAt).toISOString() : undefined,
    expiresAt:
      typeof meta.expiresAt === 'number' ? new Date(meta.expiresAt).toISOString() : undefined,
    desktopConnected: Boolean(room.desktop?.online),
    mobileOccupied,
  };
}

export async function regenerateSession(
  sessionId: string,
  desktopToken: string,
  ttlMinutes: number
): Promise<MicSessionResponse> {
  const roomId = normalizeRoomId(sessionId);
  if (!isValidRoomId(roomId)) {
    throw new Error('Invalid session ID.');
  }
  const existing = localHostSessions.get(roomId);
  if (!existing || !safeTokenEqual(desktopToken, existing.desktopToken)) {
    throw new Error('Unauthorized desktop session token.');
  }

  const user = await ensureAnonymousAuth();
  const db = getFirebaseDatabase();
  const oldRoomRef = ref(db, buildRoomPath(roomId, existing.secret));

  // Rotate the secret path: remove the old room so any old QR link/phone is immediately invalidated
  await onDisconnect(oldRoomRef).cancel().catch(() => {});
  await remove(oldRoomRef).catch(() => {});

  const effectiveTtl = clampTtl(ttlMinutes);
  const now = Date.now();
  const expiresAt = now + effectiveTtl * 60_000;
  const newSecret = generateToken();
  const newRoomRef = ref(db, buildRoomPath(roomId, newSecret));

  await set(newRoomRef, {
    meta: {
      hostUid: user.uid,
      createdAt: now,
      expiresAt,
      ttlMinutes: effectiveTtl,
      ended: false,
    },
    desktop: {
      online: true,
      updatedAt: now,
    },
  });

  await onDisconnect(newRoomRef).remove().catch(() => {});
  localHostSessions.set(roomId, { desktopToken, secret: newSecret });

  return {
    sessionId: roomId,
    mobileToken: newSecret,
    desktopToken,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
    ttlMinutes: effectiveTtl,
    connectUrl: buildConnectUrl(roomId, newSecret),
    publicUrlConfigured: true,
  };
}

export async function kickMobilePeer(
  sessionId: string,
  desktopToken: string
): Promise<void> {
  const roomId = normalizeRoomId(sessionId);
  if (!isValidRoomId(roomId)) {
    throw new Error('Invalid session ID.');
  }
  const existing = localHostSessions.get(roomId);
  if (!existing || !safeTokenEqual(desktopToken, existing.desktopToken)) {
    throw new Error('Could not disconnect mobile device.');
  }

  await ensureAnonymousAuth();
  const db = getFirebaseDatabase();
  await update(ref(db, buildRoomPath(roomId, existing.secret)), {
    mobile: null,
    offer: null,
    answer: null,
    desktopCandidates: null,
    mobileCandidates: null,
    requestOfferAt: null,
    kickedAt: Date.now(),
  });
}

export async function deleteSession(
  sessionId: string,
  desktopToken: string
): Promise<void> {
  const roomId = normalizeRoomId(sessionId);
  if (!isValidRoomId(roomId)) return;
  const existing = localHostSessions.get(roomId);
  if (!existing || !safeTokenEqual(desktopToken, existing.desktopToken)) return;

  localHostSessions.delete(roomId);
  try {
    await ensureAnonymousAuth();
    const db = getFirebaseDatabase();
    const roomRef = ref(db, buildRoomPath(roomId, existing.secret));
    await onDisconnect(roomRef).cancel().catch(() => {});
    await remove(roomRef);
  } catch {
    // Ignore cleanup errors during shutdown
  }
}
