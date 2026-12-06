import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import type { NextFunction, Request, Response } from "express";

export type Session = { identity: string; room: string; exp: number; owner?: boolean };

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
// Sunucu yeniden başlasa da oturumlar geçerli kalsın diye sabit bir gizli değerden türetilir.
const sessionKey = createHmac('sha256', process.env.SESSION_SECRET || process.env.LIVEKIT_API_SECRET || randomBytes(32).toString('hex'))
  .update('goccord-session')
  .digest();

function sign(payload: string): Buffer {
  return createHmac('sha256', sessionKey).update(payload).digest();
}

export function createSessionToken(identity: string, room: string, now = Date.now(), owner = false): string {
  const payload = Buffer.from(JSON.stringify({ identity, room, exp: now + SESSION_TTL_MS, ...(owner ? { owner: true } : {}) })).toString('base64url');
  return `${payload}.${sign(payload).toString('base64url')}`;
}

export function verifySessionToken(token: unknown, now = Date.now()): Session | null {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const expected = sign(payload);
  const received = Buffer.from(signature, 'base64url');
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (typeof session?.identity !== 'string' || typeof session?.room !== 'string' || typeof session?.exp !== 'number') return null;
    return session.exp > now ? session : null;
  } catch {
    return null;
  }
}

// Kimliği ve odayı istemcinin yazdığı değerden değil, imzalı oturumdan alır.
export function requireSession(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const session = header?.startsWith('Bearer ') ? verifySessionToken(header.slice(7)) : null;
  if (!session) return res.status(401).json({ message: 'Oturum geçersiz. Odaya yeniden gir.' });

  const requestedRoom = req.params.roomId ?? req.body?.roomId;
  if (requestedRoom !== undefined && requestedRoom !== session.room) {
    return res.status(403).json({ message: 'Bu odaya erişim iznin yok.' });
  }
  res.locals.session = session;
  if (req.body && typeof req.body === 'object') {
    req.body.roomId = session.room;
    req.body.userId = session.identity;
  }
  next();
}

const DEFAULT_ORIGINS = [
  'https://feched.onrender.com',
  'http://localhost:5050',
  'http://127.0.0.1:5050',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

export function isAllowedOrigin(origin: string, host?: string): boolean {
  const configured = (process.env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  if (DEFAULT_ORIGINS.includes(origin) || configured.includes(origin)) return true;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function livekitConnectSources(): string {
  const wsUrl = process.env.LIVEKIT_WS_URL;
  if (!wsUrl) return '';
  try {
    const { hostname, host } = new URL(wsUrl);
    // LiveKit Cloud odayı farklı bölge adreslerine yönlendirebilir.
    const target = hostname.endsWith('.livekit.cloud') ? '*.livekit.cloud' : host;
    const insecure = wsUrl.startsWith('ws://');
    return `${insecure ? 'ws' : 'wss'}://${target} ${insecure ? 'http' : 'https'}://${target}`;
  } catch {
    return '';
  }
}

export function securityHeaders() {
  const contentSecurityPolicy = [
    "default-src 'self'",
    // blob: DeepFilterNet3'ün ses işleme modülü (AudioWorklet) için gerekli.
    "script-src 'self' 'wasm-unsafe-eval' blob: https://www.youtube.com",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://*.ytimg.com https://*.ggpht.com https://res.cloudinary.com",
    "media-src 'self' blob: https://res.cloudinary.com",
    // cdn.mezon.ai: DeepFilterNet3 modeli ve wasm dosyası buradan indirilir.
    `connect-src 'self' https://res.cloudinary.com https://cdn.mezon.ai ${livekitConnectSources()}`.trim(),
    "frame-src https://www.youtube.com https://www.youtube-nocookie.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    // YouTube gömülü oynatıcısı site adresini görmezse çalmayı reddediyor.
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(self), display-capture=(self), autoplay=(self "https://www.youtube.com"), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      res.setHeader('Content-Security-Policy', contentSecurityPolicy);
    }
    next();
  };
}

// Tarayıcının bildirdiği dosya türüne güvenilmez; içeriğin başı kontrol edilir.
export function isAudioFile(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  const ascii = (start: number, end: number) => buffer.toString('latin1', start, end);
  if (ascii(0, 3) === 'ID3' || ascii(0, 4) === 'OggS' || ascii(0, 4) === 'fLaC') return true;
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return true;
  if (ascii(4, 8) === 'ftyp') return true;
  // Etiketsiz MP3 ve AAC kareleri 11 bitlik eşitleme işaretiyle başlar.
  return buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
}

// Multer dosya adlarını latin1 okur; Türkçe karakterler bozulmasın diye düzeltilir.
export function cleanFileName(originalName: string): string {
  const decoded = Buffer.from(originalName, 'latin1').toString('utf8');
  return decoded.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 100) || 'ses';
}

export function isImageFile(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true; // JPEG
  if (buffer.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n') return true;
  if (buffer.toString('latin1', 0, 6) === 'GIF87a' || buffer.toString('latin1', 0, 6) === 'GIF89a') return true;
  return buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP';
}

// Oda şifresi: tuzlu scrypt özeti. Biçim: scrypt$tuz$özet
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64url')}$${scryptSync(password, salt, 32).toString('base64url')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = scryptSync(password, Buffer.from(salt, 'base64url'), expected.length);
  return timingSafeEqual(actual, expected);
}

// Oda sahibi anahtarı rastgele ve uzun olduğu için düz SHA-256 özeti yeterlidir.
export function newOwnerKey(): string {
  return randomBytes(24).toString('base64url');
}

export function hashOwnerKey(key: string): string {
  return createHash('sha256').update(key).digest('base64url');
}

export function ownerKeyMatches(key: unknown, storedHash: string): boolean {
  if (typeof key !== 'string' || key.length > 100) return false;
  const a = Buffer.from(hashOwnerKey(key));
  const b = Buffer.from(storedHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function displayNameOf(identity: string): string {
  const index = identity.lastIndexOf('_');
  return index > 0 ? identity.slice(0, index) : identity;
}
