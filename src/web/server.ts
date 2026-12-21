import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { WebConfig } from '../config.js';
import type { Library } from '../library/library.js';
import type { Track } from '../library/types.js';
import type { UploadsManager } from '../library/uploads.js';
import type { Logger } from '../logger.js';
import { PlaylistError, type Playlist, type PlaylistStore } from '../playlists.js';
import { isZipName, UploadError, type Uploader } from '../upload/uploader.js';
import type { AccessChecker, OAuthClient } from './discordAuth.js';
import { trackDto } from './dto.js';
import { PlayerControlError, type PlayerControl } from './playerControl.js';
import {
  cookie,
  createSession,
  parseCookies,
  readSession,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  STATE_COOKIE,
  type Session,
} from './session.js';

export interface WebDeps {
  web: WebConfig;
  secret: Buffer;
  oauth: OAuthClient;
  access: AccessChecker;
  library: Library;
  uploader: Uploader;
  uploads: UploadsManager;
  playlists: PlaylistStore;
  player: PlayerControl;
  log: Logger;
  /** Папка со статикой панели (index.html, app.js, style.css, favicon.svg). */
  publicDir: string;
  maxBytes: number;
  zipMaxBytes: number;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const STATIC_FILES: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
  '/favicon.svg': { file: 'favicon.svg', type: 'image/svg+xml' },
};

const JSON_LIMIT = 1024 * 1024;
const TRACK_ID = '([0-9a-f]{12})';

/** Веб-панель: статика, вход через Discord и JSON API. Без сторонних зависимостей. */
export async function createWebServer(deps: WebDeps): Promise<Server> {
  const statics = new Map<string, { body: Buffer; type: string }>();
  for (const [route, { file, type }] of Object.entries(STATIC_FILES)) {
    statics.set(route, { body: await readFile(path.join(deps.publicDir, file)), type });
  }
  const origin = new URL(deps.web.publicUrl).origin;
  const secure = origin.startsWith('https:');

  const server = createServer((req, res) => {
    setSecurityHeaders(res, secure);
    handle(req, res).catch((err: unknown) => {
      // Недочитанное тело (отказ до загрузки) не ждём: закрываем соединение после ответа.
      if (!req.readableEnded && !res.headersSent) {
        res.setHeader('Connection', 'close');
        res.once('finish', () => req.destroy());
      }
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      if (err instanceof UploadError || err instanceof PlaylistError) {
        return sendJson(res, 400, { error: err.message });
      }
      if (err instanceof PlayerControlError) return sendJson(res, 409, { error: err.message });
      deps.log.error({ err, url: req.url, method: req.method }, 'Ошибка веб-панели');
      sendJson(res, 500, { error: 'внутренняя ошибка' });
    });
  });
  // Большие архивы по медленному каналу грузятся долго.
  server.requestTimeout = 60 * 60 * 1000;
  server.headersTimeout = 60_000;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', origin);
    const method = req.method ?? 'GET';
    const route = url.pathname;

    if (method === 'GET' || method === 'HEAD') {
      const asset = statics.get(route);
      if (asset) {
        res.writeHead(200, {
          'Content-Type': asset.type,
          'Cache-Control': 'no-cache',
          'Content-Length': asset.body.length,
        });
        res.end(method === 'HEAD' ? undefined : asset.body);
        return;
      }
    }
    if (method === 'GET' && route === '/login') return login(res);
    if (method === 'GET' && route === '/auth/callback') return callback(req, res, url);

    if (!route.startsWith('/api/')) throw new HttpError(404, 'не найдено');
    if (method !== 'GET' && method !== 'HEAD') checkCsrf(req);
    if (method === 'POST' && route === '/api/logout') {
      res.setHeader('Set-Cookie', cookie(SESSION_COOKIE, '', { secure, maxAgeSec: 0 }));
      return sendJson(res, 200, { ok: true });
    }
    const session = await authorize(req);
    return api(req, res, url, method, session);
  }

  function login(res: ServerResponse): void {
    const state = randomBytes(16).toString('hex');
    res.writeHead(302, {
      Location: deps.oauth.authorizeUrl(state),
      'Set-Cookie': cookie(STATE_COOKIE, state, { secure, maxAgeSec: 600 }),
      'Cache-Control': 'no-store',
    });
    res.end();
  }

  async function callback(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const expected = parseCookies(req.headers.cookie)[STATE_COOKIE];
    const clearState = cookie(STATE_COOKIE, '', { secure, maxAgeSec: 0 });
    const code = url.searchParams.get('code');
    if (!expected || url.searchParams.get('state') !== expected || !code) {
      res.setHeader('Set-Cookie', clearState);
      return sendPage(res, 400, 'Вход не удался: ссылка устарела. Попробуйте ещё раз.');
    }
    let user;
    try {
      user = await deps.oauth.exchange(code);
    } catch (err) {
      deps.log.warn({ err }, 'Вход в панель: ошибка Discord OAuth');
      res.setHeader('Set-Cookie', clearState);
      return sendPage(res, 502, 'Discord не подтвердил вход. Попробуйте ещё раз.');
    }
    const access = await deps.access.check(user.id);
    if (!access.ok) {
      deps.log.info({ userId: user.id }, 'Вход в панель отклонён');
      res.setHeader('Set-Cookie', clearState);
      return sendPage(res, 403, access.reason);
    }
    deps.log.info({ userId: user.id, name: user.name }, 'Вход в веб-панель');
    const value = createSession(deps.secret, {
      userId: user.id,
      name: user.name,
      avatar: user.avatar,
    });
    res.writeHead(302, {
      Location: '/',
      'Set-Cookie': [
        clearState,
        cookie(SESSION_COOKIE, value, { secure, maxAgeSec: SESSION_TTL_MS / 1000 }),
      ],
      'Cache-Control': 'no-store',
    });
    res.end();
  }

  /** Изменяющие запросы: только со своей страницы (заголовок и Origin). */
  function checkCsrf(req: IncomingMessage): void {
    const reqOrigin = req.headers.origin;
    if (req.headers['x-seryoga'] !== '1' || (reqOrigin !== undefined && reqOrigin !== origin)) {
      throw new HttpError(403, 'запрос отклонён (CSRF)');
    }
  }

  async function authorize(req: IncomingMessage): Promise<Session> {
    const session = readSession(deps.secret, parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    if (!session) throw new HttpError(401, 'нужно войти через Discord');
    // Права проверяются на каждый запрос: сняли роль DJ — доступ пропадает (кэш 30 с).
    const access = await deps.access.check(session.userId);
    if (!access.ok) throw new HttpError(403, access.reason);
    return session;
  }

  async function api(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    method: string,
    session: Session,
  ): Promise<void> {
    const route = url.pathname.slice('/api'.length);
    const actor = `${session.name} (веб)`;
    let m: RegExpMatchArray | null;

    if (method === 'GET' && route === '/me') {
      return sendJson(res, 200, {
        name: session.name,
        avatar: session.avatar,
        limits: { mp3Mb: deps.uploader.maxMb, zipMb: deps.uploader.zipMaxMb },
      });
    }

    // --- Библиотека ---
    if (method === 'GET' && route === '/tracks') {
      return sendJson(res, 200, {
        scanning: deps.library.isScanning,
        tracks: deps.library.all().map(trackDto),
      });
    }
    if (method === 'GET' && (m = route.match(new RegExp(`^/tracks/${TRACK_ID}/audio$`)))) {
      return streamAudio(req, res, trackOr404(m[1]!));
    }
    if (method === 'PATCH' && (m = route.match(new RegExp(`^/tracks/${TRACK_ID}$`)))) {
      const body = await readJson<{ name?: unknown }>(req);
      if (typeof body.name !== 'string' || !body.name.trim()) {
        throw new HttpError(400, 'введите новое имя файла');
      }
      const track = trackOr404(m[1]!);
      const renamed = await deps.uploads.rename(track, body.name);
      deps.log.info(
        { by: session.userId, from: track.relPath, to: renamed.relPath },
        'Трек переименован в панели',
      );
      return sendJson(res, 200, { track: trackDto(renamed) });
    }
    if (method === 'DELETE' && (m = route.match(new RegExp(`^/tracks/${TRACK_ID}$`)))) {
      const track = trackOr404(m[1]!);
      await deps.uploads.delete(track);
      deps.log.info({ by: session.userId, relPath: track.relPath }, 'Трек удалён в панели');
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'POST' && route === '/upload') return upload(req, res, url, session);

    // --- Плейлисты ---
    if (method === 'GET' && route === '/playlists') {
      return sendJson(res, 200, { playlists: deps.playlists.list().map(playlistDto) });
    }
    if (method === 'POST' && route === '/playlists') {
      const body = await readJson<{ name?: unknown; trackIds?: unknown }>(req);
      const playlist = deps.playlists.create(str(body.name), ids(body.trackIds ?? []));
      deps.log.info({ by: session.userId, name: playlist.name }, 'Создан плейлист');
      return sendJson(res, 200, { playlist: playlistDto(playlist) });
    }
    if (method === 'PUT' && (m = route.match(/^\/playlists\/([0-9a-f]{12})$/))) {
      const body = await readJson<{ name?: unknown; trackIds?: unknown }>(req);
      const playlist = deps.playlists.update(m[1]!, {
        ...(body.name !== undefined ? { name: str(body.name) } : {}),
        ...(body.trackIds !== undefined ? { trackIds: ids(body.trackIds) } : {}),
      });
      return sendJson(res, 200, { playlist: playlistDto(playlist) });
    }
    if (method === 'DELETE' && (m = route.match(/^\/playlists\/([0-9a-f]{12})$/))) {
      if (!deps.playlists.delete(m[1]!)) throw new HttpError(404, 'плейлист не найден');
      deps.log.info({ by: session.userId, id: m[1] }, 'Удалён плейлист');
      return sendJson(res, 200, { ok: true });
    }

    // --- Плеер ---
    if (method === 'GET' && route === '/player') {
      return sendJson(res, 200, { player: deps.player.state() });
    }
    if (
      method === 'POST' &&
      (m = route.match(/^\/player\/(toggle|skip|previous|stop|shuffle|repeat)$/))
    ) {
      await deps.player.act(m[1] as Parameters<PlayerControl['act']>[0], actor);
      return sendJson(res, 200, { player: deps.player.state() });
    }
    if (method === 'POST' && route === '/player/enqueue') {
      const body = await readJson<{ trackIds?: unknown; playlistId?: unknown; mode?: unknown }>(
        req,
      );
      const mode = body.mode;
      if (mode !== 'add' && mode !== 'next' && mode !== 'now' && mode !== 'replace') {
        throw new HttpError(400, 'неизвестный режим');
      }
      let list: string[];
      if (typeof body.playlistId === 'string') {
        const playlist = deps.playlists.get(body.playlistId);
        if (!playlist) throw new HttpError(404, 'плейлист не найден');
        list = playlist.trackIds;
      } else {
        list = ids(body.trackIds);
      }
      const message = await deps.player.enqueue(list, mode, actor);
      return sendJson(res, 200, { message, player: deps.player.state() });
    }

    throw new HttpError(404, 'не найдено');
  }

  async function upload(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    session: Session,
  ): Promise<void> {
    const name = url.searchParams.get('name') ?? '';
    const size = Number(req.headers['content-length']);
    if (!/\.(mp3|zip)$/i.test(name)) throw new HttpError(400, 'нужен файл .mp3 или .zip');
    if (!Number.isInteger(size) || size <= 0) throw new HttpError(411, 'не указан размер файла');
    const limit = isZipName(name) ? deps.zipMaxBytes : deps.maxBytes;
    if (size > limit) {
      throw new HttpError(413, `файл больше ${Math.round(limit / 1024 ** 2)} МБ`);
    }
    const report = await deps.uploader.uploadAll([{ name, size, body: req }]);
    // Загрузка отклонена до чтения тела — остаток не ждём.
    if (!req.readableEnded) {
      res.setHeader('Connection', 'close');
      res.once('finish', () => req.destroy());
    }
    const added = report.outcomes.filter((o) => o.ok).length;
    deps.log.info(
      { by: session.userId, name, added, failed: report.outcomes.length - added },
      'Загрузка через панель',
    );
    sendJson(res, 200, {
      outcomes: report.outcomes.map((o) =>
        o.ok ? { ok: true, name: o.name, track: trackDto(o.track) } : o,
      ),
      notes: report.notes,
    });
  }

  function trackOr404(id: string): Track {
    const track = deps.library.get(id);
    if (!track) throw new HttpError(404, 'трек не найден — обновите список');
    return track;
  }

  async function streamAudio(
    req: IncomingMessage,
    res: ServerResponse,
    track: Track,
  ): Promise<void> {
    const file = await deps.library.resolvePlayablePath(track).catch(() => {
      throw new HttpError(404, 'файл не найден');
    });
    const { size } = await stat(file);
    const headers: Record<string, string | number> = {
      'Content-Type': 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600',
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    let start = 0;
    let end = size - 1;
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(Number(range[2]), size - 1);
      } else {
        start = Math.max(0, size - Number(range[2]));
      }
      if (start > end || start >= size) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': end - start + 1,
      });
    } else {
      res.writeHead(200, { ...headers, 'Content-Length': size });
    }
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = createReadStream(file, { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  return server;
}

function playlistDto(p: Playlist) {
  return { id: p.id, name: p.name, trackIds: p.trackIds, updatedAt: p.updatedAt };
}

function str(v: unknown): string {
  if (typeof v !== 'string') throw new HttpError(400, 'введите название');
  return v;
}

function ids(v: unknown): string[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) {
    throw new HttpError(400, 'нужен список ID треков');
  }
  return v;
}

async function readJson<T>(req: IncomingMessage): Promise<T> {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
    throw new HttpError(415, 'нужен JSON');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > JSON_LIMIT) throw new HttpError(413, 'слишком большой запрос');
    chunks.push(chunk as Buffer);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (typeof data !== 'object' || data === null) throw new Error('not an object');
    return data as T;
  } catch {
    throw new HttpError(400, 'неверный JSON');
  }
}

function setSecurityHeaders(res: ServerResponse, secure: boolean): void {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' https://cdn.discordapp.com data:; media-src 'self'; " +
      "script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; " +
      "base-uri 'none'; form-action 'self'",
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Простая страница с сообщением (ошибки входа). */
function sendPage(res: ServerResponse, status: number, message: string): void {
  const body = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>seryoga</title><link rel="stylesheet" href="/style.css"></head><body><main class="center"><h1>seryoga</h1><p>${escapeHtml(message)}</p><p><a class="btn" href="/login">Войти ещё раз</a></p></main></body></html>`;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}
