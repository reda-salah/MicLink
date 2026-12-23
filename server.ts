import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const isProduction = process.env.NODE_ENV === 'production';

const MIN_TTL_MINUTES = 5;
const MAX_TTL_MINUTES = 240;
const DEFAULT_TTL_MINUTES = clampTtl(
  Number.parseInt(process.env.SESSION_TTL_MINUTES || '60', 10)
);
const MAX_WS_PAYLOAD_BYTES = 128 * 1024;
const CLEANUP_INTERVAL_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 25_000;
const SESSION_CREATE_RATE_LIMIT_MAX = 10;
const SESSION_CREATE_RATE_LIMIT_WINDOW_MS = 60_000;
const WS_CONNECT_RATE_LIMIT_MAX = 30;
const WS_CONNECT_RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_KEYS = 10_000;
const WS_CLOSE_GRACE_MS = 5_000;

interface PeerDeviceInfo {
  name: string;
  platform: string;
  browser: string;
  isSimulated?: boolean;
}

interface ManagedSocket extends WebSocket {
  isAlive?: boolean;
  sessionId?: string;
  role?: 'desktop' | 'mobile';
}

interface MicSession {
  sessionId: string;
  desktopToken: string;
  mobileToken: string;
  createdAt: number;
  expiresAt: number;
  ttlMinutes: number;
  desktopWs: ManagedSocket | null;
  mobileWs: ManagedSocket | null;
  mobileDevice: PeerDeviceInfo | null;
  ended: boolean;
}

const sessions = new Map<string, MicSession>();
let activeWss: WebSocketServer | null = null;

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

interface RateLimiter {
  check: (key: string) => { allowed: boolean; retryAfterSec: number };
  stop: () => void;
}

function createRateLimiter(maxRequests: number, windowMs: number): RateLimiter {
  const buckets = new Map<string, RateLimitBucket>();

  const prune = (now: number) => {
    for (const [key, bucket] of buckets.entries()) {
      if (now >= bucket.resetAt) {
        buckets.delete(key);
      }
    }
  };

  const timer = setInterval(() => prune(Date.now()), windowMs);
  timer.unref();

  return {
    check(key: string) {
      const now = Date.now();
      const existing = buckets.get(key);
      if (!existing || now >= existing.resetAt) {
        if (buckets.size >= RATE_LIMIT_MAX_KEYS) {
          prune(now);
          if (buckets.size >= RATE_LIMIT_MAX_KEYS) {
            const oldestKey = buckets.keys().next().value;
            if (oldestKey !== undefined) {
              buckets.delete(oldestKey);
            }
          }
        }
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return { allowed: true, retryAfterSec: 0 };
      }

      if (existing.count >= maxRequests) {
        const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
        return { allowed: false, retryAfterSec };
      }

      existing.count += 1;
      return { allowed: true, retryAfterSec: 0 };
    },
    stop() {
      clearInterval(timer);
      buckets.clear();
    },
  };
}

function normalizeIp(raw: string | undefined): string {
  const cleaned = sanitizeText(raw, 64);
  if (!cleaned) return 'unknown';
  return cleaned.startsWith('::ffff:') ? cleaned.slice(7) : cleaned;
}

function getRequestIp(req: express.Request): string {
  return normalizeIp(req.ip || req.socket.remoteAddress);
}

function getIncomingIp(req: http.IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const parts = forwarded.split(',').map((part) => part.trim()).filter(Boolean);
    if (parts.length > 0) {
      // Use the rightmost entry appended by the reverse proxy to prevent client spoofing
      return normalizeIp(parts[parts.length - 1]);
    }
  }
  return normalizeIp(req.socket.remoteAddress);
}

function clampTtl(value: number): number {
  if (!Number.isFinite(value)) return 60;
  return Math.min(MAX_TTL_MINUTES, Math.max(MIN_TTL_MINUTES, Math.round(value)));
}

function generateSessionId(): string {
  // Clean 10-char URL-safe uppercase alphanumeric code for easy verbal/manual verification
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(10);
  let id = '';
  for (let i = 0; i < bytes.length; i += 1) {
    id += alphabet[bytes[i] % alphabet.length];
  }
  return id;
}

function generateToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function safeTokenEqual(provided: string | undefined | null, expected: string): boolean {
  if (typeof provided !== 'string' || provided.length === 0) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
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

function getBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim();
}

function getConfiguredPublicUrl(): string | null {
  const raw = (process.env.APP_URL || '').trim();
  if (!raw || raw === 'MY_APP_URL') return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function getTrustedHostHeader(headers: http.IncomingHttpHeaders): string | undefined {
  if (!isProduction) {
    const forwardedHost = headers['x-forwarded-host'];
    if (typeof forwardedHost === 'string' && forwardedHost.trim()) {
      return forwardedHost;
    }
  }
  return typeof headers.host === 'string' ? headers.host : undefined;
}

function deriveRequestOrigin(req: express.Request): string {
  const configured = getConfiguredPublicUrl();
  if (configured) return configured;
  if (isProduction) {
    const proto = req.protocol || 'http';
    const host = sanitizeText(req.headers.host, 128) || `localhost:${PORT}`;
    return `${proto}://${host}`;
  }
  const forwardedProto = sanitizeText(req.headers['x-forwarded-proto'], 16).split(',')[0].trim();
  const proto = forwardedProto || req.protocol || 'http';
  const forwardedHost = sanitizeText(req.headers['x-forwarded-host'], 128).split(',')[0].trim();
  const host = forwardedHost || sanitizeText(req.headers.host, 128) || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function isOriginAllowed(origin: string | undefined, hostHeader: string | undefined): boolean {
  if (!origin) return true; // Non-browser clients / same-origin requests without Origin header
  try {
    const parsedOrigin = new URL(origin);
    const configured = getConfiguredPublicUrl();
    if (isProduction) {
      if (configured) {
        return parsedOrigin.origin === configured;
      }
      // When APP_URL is unset in production, only allow exact match against the direct Host header
      const host = (hostHeader || '').split(',')[0].trim().toLowerCase();
      return Boolean(host) && parsedOrigin.host.toLowerCase() === host;
    }
    if (configured && parsedOrigin.origin === configured) return true;
    const host = (hostHeader || '').split(',')[0].trim().toLowerCase();
    if (host && parsedOrigin.host.toLowerCase() === host) return true;
    // Allow localhost loopback during local development
    if (
      parsedOrigin.hostname === 'localhost' ||
      parsedOrigin.hostname === '127.0.0.1'
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function parseUrlList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => /^(stun|stuns|turn|turns):/i.test(entry));
}

function getIceConfig() {
  const stunUrls = parseUrlList(process.env.STUN_URLS);
  const effectiveStun =
    stunUrls.length > 0
      ? stunUrls
      : [
          'stun:stun.l.google.com:19302',
          'stun:stun1.l.google.com:19302',
        ];

  const iceServers: Array<{
    urls: string | string[];
    username?: string;
    credential?: string;
  }> = [{ urls: effectiveStun }];

  const turnUrls = parseUrlList(process.env.TURN_URLS);
  const turnUsername = (process.env.TURN_USERNAME || '').trim();
  const turnCredential = (process.env.TURN_CREDENTIAL || '').trim();
  const turnConfigured = turnUrls.length > 0 && Boolean(turnUsername) && Boolean(turnCredential);

  if (turnConfigured) {
    iceServers.push({
      urls: turnUrls,
      username: turnUsername,
      credential: turnCredential,
    });
  }

  return {
    iceServers,
    turnConfigured,
    stunCount: effectiveStun.length,
    turnCount: turnConfigured ? turnUrls.length : 0,
    warning: turnConfigured
      ? null
      : 'TURN relay is not configured on this server. Connections work best when both devices share the same Wi-Fi network; strict firewalls or carrier NAT may block direct peer-to-peer audio.',
  };
}

function sendJson(ws: WebSocket | null, payload: unknown): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Socket likely closed between readyState check and send
  }
}

function closeSocketSafely(ws: WebSocket | null, code: number, reason: string): void {
  if (!ws) return;
  try {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close(code, reason);
    }
  } catch {
    // Ignore close errors
  }
}

function isSessionExpired(session: MicSession): boolean {
  return Date.now() >= session.expiresAt;
}

function cleanupSession(sessionId: string, reason: 'expired' | 'ended'): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  session.ended = true;
  const event =
    reason === 'expired'
      ? { type: 'session:expired' }
      : { type: 'session:ended', reason: 'Session ended by desktop host.' };
  const closeCode = reason === 'expired' ? 4010 : 4000;

  const socketsToClose = new Set<ManagedSocket>();
  if (session.desktopWs) socketsToClose.add(session.desktopWs);
  if (session.mobileWs) socketsToClose.add(session.mobileWs);
  if (activeWss) {
    for (const client of activeWss.clients) {
      const managed = client as ManagedSocket;
      if (managed.sessionId === sessionId) {
        socketsToClose.add(managed);
      }
    }
  }

  for (const ws of socketsToClose) {
    sendJson(ws, event);
    closeSocketSafely(ws, closeCode, reason);
    if (ws.readyState !== WebSocket.CLOSED) {
      const terminateTimer = setTimeout(() => {
        if (ws.readyState !== WebSocket.CLOSED) {
          try {
            ws.terminate();
          } catch {
            // Ignore termination errors
          }
        }
      }, WS_CLOSE_GRACE_MS);
      terminateTimer.unref();
    }
  }

  session.desktopWs = null;
  session.mobileWs = null;
  session.mobileDevice = null;
  sessions.delete(sessionId);
}

// Periodic cleanup for expired sessions
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [id, session] of sessions.entries()) {
    if (now >= session.expiresAt) {
      cleanupSession(id, 'expired');
    }
  }
}, CLEANUP_INTERVAL_MS);
cleanupTimer.unref();

const ALLOWED_RELAY_TYPES = new Set([
  'webrtc:offer',
  'webrtc:answer',
  'webrtc:ice-candidate',
  'webrtc:request-offer',
  'peer:audio-settings',
  'peer:audio-state',
  'peer:device-info',
]);

async function startServer() {
  if (isProduction && !getConfiguredPublicUrl()) {
    console.warn(
      'Warning: APP_URL is not configured in production. Cross-origin requests will be rejected and only exact Host header matches will be permitted.'
    );
  }

  const sessionCreateLimiter = createRateLimiter(
    SESSION_CREATE_RATE_LIMIT_MAX,
    SESSION_CREATE_RATE_LIMIT_WINDOW_MS
  );
  const wsConnectLimiter = createRateLimiter(
    WS_CONNECT_RATE_LIMIT_MAX,
    WS_CONNECT_RATE_LIMIT_WINDOW_MS
  );

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));

  // Basic security headers suited for iframe preview compatibility
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Same-origin check on API routes
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    const host = getTrustedHostHeader(req.headers);
    if (origin && !isOriginAllowed(origin, host)) {
      res.status(403).json({ error: 'Origin not permitted.' });
      return;
    }
    next();
  });

  // Runtime environment metadata (no secrets)
  app.get('/api/runtime-info', (req, res) => {
    const configuredUrl = getConfiguredPublicUrl();
    const requestOrigin = deriveRequestOrigin(req);
    res.json({
      publicBaseUrl: configuredUrl,
      hasConfiguredPublicUrl: Boolean(configuredUrl),
      sessionStoreMode: 'in-memory-single-instance',
      defaultTtlMinutes: DEFAULT_TTL_MINUTES,
      activeSessionsCount: sessions.size,
      isHttps: requestOrigin.startsWith('https://'),
    });
  });

  // Public WebRTC ICE server config (strictly from server env; never fabricates TURN creds)
  app.get('/api/ice-config', (_req, res) => {
    res.json(getIceConfig());
  });

  // Create a new wireless mic session
  app.post('/api/sessions', (req, res) => {
    const rateCheck = sessionCreateLimiter.check(getRequestIp(req));
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSec));
      res.status(429).json({
        error: 'Too many sessions created. Please wait a minute and try again.',
      });
      return;
    }

    const requestedTtl = Number(req.body?.ttlMinutes ?? DEFAULT_TTL_MINUTES);
    const ttlMinutes = clampTtl(requestedTtl);

    let sessionId = generateSessionId();
    while (sessions.has(sessionId)) {
      sessionId = generateSessionId();
    }

    const desktopToken = generateToken();
    const mobileToken = generateToken();
    const createdAt = Date.now();
    const expiresAt = createdAt + ttlMinutes * 60_000;

    const session: MicSession = {
      sessionId,
      desktopToken,
      mobileToken,
      createdAt,
      expiresAt,
      ttlMinutes,
      desktopWs: null,
      mobileWs: null,
      mobileDevice: null,
      ended: false,
    };

    sessions.set(sessionId, session);

    const origin = deriveRequestOrigin(req);
    const connectUrl = `${origin}/connect/${encodeURIComponent(sessionId)}?token=${encodeURIComponent(mobileToken)}`;

    res.status(201).json({
      sessionId,
      mobileToken,
      desktopToken,
      createdAt: new Date(createdAt).toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
      ttlMinutes,
      connectUrl,
      publicUrlConfigured: Boolean(getConfiguredPublicUrl()),
    });
  });

  // Validate a mobile connection link token (never returns desktopToken)
  app.get('/api/sessions/:sessionId/validate', (req, res) => {
    const sessionId = sanitizeText(req.params.sessionId, 32).toUpperCase();
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const session = sessions.get(sessionId);

    if (!session || session.ended) {
      res.status(404).json({
        valid: false,
        sessionId,
        desktopConnected: false,
        mobileOccupied: false,
        code: 'NOT_FOUND',
        error: 'This session does not exist or has already ended.',
      });
      return;
    }

    if (isSessionExpired(session)) {
      cleanupSession(sessionId, 'expired');
      res.status(410).json({
        valid: false,
        sessionId,
        desktopConnected: false,
        mobileOccupied: false,
        code: 'EXPIRED',
        error: 'This session has expired. Ask the desktop host to start a new session.',
      });
      return;
    }

    if (!safeTokenEqual(token, session.mobileToken)) {
      res.status(401).json({
        valid: false,
        sessionId,
        desktopConnected: false,
        mobileOccupied: false,
        code: 'INVALID_TOKEN',
        error: 'Invalid or revoked connection token. Scan the latest QR code on the desktop.',
      });
      return;
    }

    const mobileOccupied =
      Boolean(session.mobileWs) && session.mobileWs?.readyState === WebSocket.OPEN;

    res.json({
      valid: true,
      sessionId: session.sessionId,
      createdAt: new Date(session.createdAt).toISOString(),
      expiresAt: new Date(session.expiresAt).toISOString(),
      desktopConnected:
        Boolean(session.desktopWs) && session.desktopWs?.readyState === WebSocket.OPEN,
      mobileOccupied,
    });
  });

  // Regenerate mobile token and kick any currently connected mobile device
  app.post('/api/sessions/:sessionId/regenerate', (req, res) => {
    const sessionId = sanitizeText(req.params.sessionId, 32).toUpperCase();
    const session = sessions.get(sessionId);
    if (!session || session.ended) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    if (isSessionExpired(session)) {
      cleanupSession(sessionId, 'expired');
      res.status(410).json({ error: 'Session expired.' });
      return;
    }
    if (!safeTokenEqual(getBearerToken(req), session.desktopToken)) {
      res.status(401).json({ error: 'Unauthorized desktop session token.' });
      return;
    }

    const requestedTtl = Number(req.body?.ttlMinutes ?? session.ttlMinutes);
    const ttlMinutes = clampTtl(requestedTtl);
    session.mobileToken = generateToken();
    session.ttlMinutes = ttlMinutes;
    session.expiresAt = Date.now() + ttlMinutes * 60_000;

    if (session.mobileWs) {
      sendJson(session.mobileWs, {
        type: 'session:ended',
        reason: 'The desktop host rotated this session link.',
      });
      closeSocketSafely(session.mobileWs, 4001, 'Token rotated');
      session.mobileWs = null;
      session.mobileDevice = null;
      sendJson(session.desktopWs, {
        type: 'peer:left',
        role: 'mobile',
        reason: 'Session link rotated',
      });
    }

    const origin = deriveRequestOrigin(req);
    const connectUrl = `${origin}/connect/${encodeURIComponent(sessionId)}?token=${encodeURIComponent(session.mobileToken)}`;

    res.json({
      sessionId: session.sessionId,
      mobileToken: session.mobileToken,
      desktopToken: session.desktopToken,
      createdAt: new Date(session.createdAt).toISOString(),
      expiresAt: new Date(session.expiresAt).toISOString(),
      ttlMinutes: session.ttlMinutes,
      connectUrl,
      publicUrlConfigured: Boolean(getConfiguredPublicUrl()),
    });
  });

  // Disconnect currently connected mobile mic without ending session
  app.post('/api/sessions/:sessionId/kick-mobile', (req, res) => {
    const sessionId = sanitizeText(req.params.sessionId, 32).toUpperCase();
    const session = sessions.get(sessionId);
    if (!session || session.ended) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    if (!safeTokenEqual(getBearerToken(req), session.desktopToken)) {
      res.status(401).json({ error: 'Unauthorized desktop session token.' });
      return;
    }
    if (session.mobileWs) {
      sendJson(session.mobileWs, {
        type: 'peer:left',
        role: 'desktop',
        reason: 'Disconnected by desktop host.',
      });
      closeSocketSafely(session.mobileWs, 4002, 'Disconnected by host');
      session.mobileWs = null;
      session.mobileDevice = null;
    }
    res.json({ ok: true });
  });

  // End session completely
  app.delete('/api/sessions/:sessionId', (req, res) => {
    const sessionId = sanitizeText(req.params.sessionId, 32).toUpperCase();
    const session = sessions.get(sessionId);
    if (!session) {
      res.status(204).end();
      return;
    }
    if (!safeTokenEqual(getBearerToken(req), session.desktopToken)) {
      res.status(401).json({ error: 'Unauthorized desktop session token.' });
      return;
    }
    cleanupSession(sessionId, 'ended');
    res.status(204).end();
  });

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', activeSessions: sessions.size });
  });

  // Attach Vite middleware in dev or static dist files in production
  const httpServer = http.createServer(app);

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (req, res) => {
        if (req.path.startsWith('/api/')) {
          res.status(404).json({ error: 'API route not found' });
          return;
        }
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      app.get('*', (_req, res) => {
        res.status(503).send('Build output not found. Run npm run build first.');
      });
    }
  }

  // Real-time WebSocket signaling server attached to same HTTP server & port
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });
  activeWss = wss;

  httpServer.on('upgrade', (request, socket, head) => {
    const host = getTrustedHostHeader(request.headers);
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(request.url || '/', `http://${host || 'localhost'}`);
    } catch {
      socket.destroy();
      return;
    }

    if (parsedUrl.pathname !== '/ws/signaling') {
      // Allow Vite/other upgrade listeners if any (HMR is disabled in preview)
      return;
    }

    const wsRateCheck = wsConnectLimiter.check(getIncomingIp(request));
    if (!wsRateCheck.allowed) {
      socket.write(
        `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${wsRateCheck.retryAfterSec}\r\nConnection: close\r\n\r\n`
      );
      socket.destroy();
      return;
    }

    if (!isOriginAllowed(request.headers.origin, host)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, parsedUrl);
    });
  });

  wss.on('connection', (rawWs: WebSocket, _req: http.IncomingMessage, parsedUrl: URL) => {
    const ws = rawWs as ManagedSocket;
    ws.isAlive = true;

    const sessionId = sanitizeText(parsedUrl.searchParams.get('sessionId'), 32).toUpperCase();
    const roleParam = parsedUrl.searchParams.get('role');
    const token = parsedUrl.searchParams.get('token') || '';

    if (roleParam !== 'desktop' && roleParam !== 'mobile') {
      sendJson(ws, { type: 'error', code: 'BAD_ROLE', message: 'Invalid peer role.' });
      closeSocketSafely(ws, 4003, 'Invalid role');
      return;
    }

    const session = sessions.get(sessionId);
    if (!session || session.ended) {
      sendJson(ws, { type: 'error', code: 'NOT_FOUND', message: 'Session not found or ended.' });
      closeSocketSafely(ws, 4004, 'Session not found');
      return;
    }

    if (isSessionExpired(session)) {
      cleanupSession(sessionId, 'expired');
      return;
    }

    const expectedToken = roleParam === 'desktop' ? session.desktopToken : session.mobileToken;
    if (!safeTokenEqual(token, expectedToken)) {
      sendJson(ws, { type: 'error', code: 'UNAUTHORIZED', message: 'Invalid session token.' });
      closeSocketSafely(ws, 4001, 'Unauthorized');
      return;
    }

    // Enforce single desktop and single mobile microphone per session
    if (roleParam === 'mobile') {
      if (session.mobileWs && session.mobileWs.readyState === WebSocket.OPEN) {
        sendJson(ws, {
          type: 'error',
          code: 'OCCUPIED',
          message: 'Another mobile microphone is already connected to this session.',
        });
        closeSocketSafely(ws, 4009, 'Session occupied');
        return;
      }
      session.mobileWs = ws;
    } else {
      // Allow desktop host tab refresh to cleanly take over its own desktop slot
      if (session.desktopWs && session.desktopWs !== ws && session.desktopWs.readyState === WebSocket.OPEN) {
        closeSocketSafely(session.desktopWs, 4008, 'Replaced by newer desktop connection');
      }
      session.desktopWs = ws;
    }

    ws.sessionId = sessionId;
    ws.role = roleParam;

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    // Send initial authoritative state snapshot
    sendJson(ws, {
      type: 'session:state',
      desktopConnected:
        Boolean(session.desktopWs) && session.desktopWs?.readyState === WebSocket.OPEN,
      mobileConnected:
        Boolean(session.mobileWs) && session.mobileWs?.readyState === WebSocket.OPEN,
      mobileDevice: session.mobileDevice,
      expiresAt: new Date(session.expiresAt).toISOString(),
    });

    // Notify opposite peer
    const peer = roleParam === 'desktop' ? session.mobileWs : session.desktopWs;
    sendJson(peer, {
      type: 'peer:joined',
      role: roleParam,
      device: roleParam === 'mobile' ? session.mobileDevice ?? undefined : undefined,
    });

    ws.on('message', (data) => {
      const currentSession = sessions.get(sessionId);
      if (!currentSession || currentSession.ended || isSessionExpired(currentSession)) {
        cleanupSession(sessionId, 'expired');
        return;
      }

      let message: Record<string, unknown>;
      try {
        const text = typeof data === 'string' ? data : data.toString('utf8');
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
          return;
        }
        message = parsed as Record<string, unknown>;
      } catch {
        return;
      }

      const msgType = message.type as string;
      if (!ALLOWED_RELAY_TYPES.has(msgType)) {
        return;
      }

      // Enforce role boundaries on certain messages
      if (msgType === 'peer:audio-settings' && roleParam !== 'desktop') return;
      if (msgType === 'webrtc:offer' && roleParam !== 'desktop') return;
      if (msgType === 'webrtc:answer' && roleParam !== 'mobile') return;
      if (msgType === 'webrtc:request-offer' && roleParam !== 'mobile') return;

      if (msgType === 'peer:device-info' && roleParam === 'mobile') {
        const cleanDevice = sanitizeDeviceInfo(message.device);
        currentSession.mobileDevice = cleanDevice;
        sendJson(currentSession.desktopWs, { type: 'peer:device-info', device: cleanDevice });
        return;
      }

      const target = roleParam === 'desktop' ? currentSession.mobileWs : currentSession.desktopWs;
      sendJson(target, message);
    });

    ws.on('close', () => {
      const currentSession = sessions.get(sessionId);
      if (!currentSession) return;
      if (roleParam === 'desktop' && currentSession.desktopWs === ws) {
        currentSession.desktopWs = null;
        sendJson(currentSession.mobileWs, {
          type: 'peer:left',
          role: 'desktop',
          reason: 'Desktop disconnected',
        });
      } else if (roleParam === 'mobile' && currentSession.mobileWs === ws) {
        currentSession.mobileWs = null;
        currentSession.mobileDevice = null;
        sendJson(currentSession.desktopWs, {
          type: 'peer:left',
          role: 'mobile',
          reason: 'Mobile disconnected',
        });
      }
    });
  });

  // WebSocket heartbeat to catch dropped mobile radios / locked screens
  const heartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      const ws = client as ManagedSocket;
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();

  httpServer.on('close', () => {
    clearInterval(heartbeatTimer);
    clearInterval(cleanupTimer);
    sessionCreateLimiter.stop();
    wsConnectLimiter.stop();
    activeWss = null;
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`MicLink server listening on http://0.0.0.0:${PORT} (${isProduction ? 'production' : 'development'})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start MicLink server:', err);
  process.exit(1);
});
