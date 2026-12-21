import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Сколько живёт вход в панель. */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE = 'seryoga_session';
export const STATE_COOKIE = 'seryoga_oauth';

export interface Session {
  userId: string;
  name: string;
  avatar: string | null;
  expires: number;
}

/**
 * Секрет подписи cookie: data/web-secret, создаётся при первом запуске (права 600).
 * Сессии переживают перезапуск; чтобы выкинуть всех из панели, удалите файл.
 */
export async function loadOrCreateSecret(dataDir: string): Promise<Buffer> {
  const file = path.join(dataDir, 'web-secret');
  try {
    const hex = (await readFile(file, 'utf8')).trim();
    if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const secret = randomBytes(32);
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, secret.toString('hex'), { mode: 0o600 });
  await chmod(file, 0o600);
  return secret;
}

function mac(secret: Buffer, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

/** Подписанное значение: base64url(JSON) + «.» + HMAC-SHA256. */
export function signValue(secret: Buffer, data: object): string {
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
  return `${payload}.${mac(secret, payload)}`;
}

export function verifyValue(secret: Buffer, value: string | undefined): unknown {
  if (!value) return null;
  const dot = value.indexOf('.');
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(mac(secret, payload));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

export function createSession(
  secret: Buffer,
  user: { userId: string; name: string; avatar: string | null },
  now = Date.now(),
): string {
  const session: Session = { ...user, expires: now + SESSION_TTL_MS };
  return signValue(secret, session);
}

export function readSession(
  secret: Buffer,
  value: string | undefined,
  now = Date.now(),
): Session | null {
  const data = verifyValue(secret, value) as Partial<Session> | null;
  if (
    !data ||
    typeof data.userId !== 'string' ||
    !/^\d{17,20}$/.test(data.userId) ||
    typeof data.name !== 'string' ||
    typeof data.expires !== 'number' ||
    data.expires < now
  ) {
    return null;
  }
  return {
    userId: data.userId,
    name: data.name,
    avatar: data.avatar ?? null,
    expires: data.expires,
  };
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    if (!key || key in out) continue;
    try {
      out[key] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      // Битая cookie — игнорируем.
    }
  }
  return out;
}

export function cookie(
  name: string,
  value: string,
  opts: { secure: boolean; maxAgeSec: number; sameSite?: 'Lax' | 'Strict' },
): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${opts.sameSite ?? 'Lax'}`,
    `Max-Age=${opts.maxAgeSec}`,
    ...(opts.secure ? ['Secure'] : []),
  ].join('; ');
}
