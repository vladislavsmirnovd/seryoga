import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WebConfig } from '../src/config.js';
import { Library } from '../src/library/library.js';
import { UploadsManager } from '../src/library/uploads.js';
import { logger } from '../src/logger.js';
import { PlaylistStore } from '../src/playlists.js';
import { Uploader } from '../src/upload/uploader.js';
import type { AccessResult } from '../src/web/discordAuth.js';
import { PlayerControlError, type PlayerControl } from '../src/web/playerControl.js';
import { createWebServer } from '../src/web/server.js';
import {
  createSession,
  parseCookies,
  readSession,
  SESSION_TTL_MS,
  signValue,
  verifyValue,
} from '../src/web/session.js';

logger.level = 'silent';

const USER = '123456789012345678';
const secret = Buffer.alloc(32, 1);

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('сессии', () => {
  it('подпись проверяется, подделка и чужой ключ отклоняются', () => {
    const v = signValue(secret, { a: 1 });
    expect(verifyValue(secret, v)).toEqual({ a: 1 });
    expect(verifyValue(Buffer.alloc(32, 2), v)).toBeNull();
    const [payload, mac] = v.split('.');
    const forged = Buffer.from(JSON.stringify({ a: 2 })).toString('base64url');
    expect(verifyValue(secret, `${forged}.${mac}`)).toBeNull();
    expect(verifyValue(secret, payload)).toBeNull();
    expect(verifyValue(secret, undefined)).toBeNull();
  });

  it('сессия истекает', () => {
    const v = createSession(secret, { userId: USER, name: 'Вася', avatar: null }, 1000);
    expect(readSession(secret, v, 2000)?.userId).toBe(USER);
    expect(readSession(secret, v, 1000 + SESSION_TTL_MS + 1)).toBeNull();
  });

  it('parseCookies берёт первое значение и переживает мусор', () => {
    expect(parseCookies('a=1; b=%D1%8F; a=2; bad; c=%E0%A4%A')).toEqual({ a: '1', b: 'я' });
  });
});

describe('плейлисты', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'seryoga-pl-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('создание, уникальные имена, правка, удаление ID и сохранение на диск', async () => {
    const store = PlaylistStore.inDir(dir, logger);
    const p = store.create('  Вечер  ', ['aaaaaaaaaaaa', 'bbbbbbbbbbbb']);
    expect(p.name).toBe('Вечер');
    expect(() => store.create('вечер')).toThrow(/уже есть/);
    expect(() => store.create('x', ['../../etc'])).toThrow(/ID/);
    store.update(p.id, { name: 'Ночь' });
    store.renameTrackId('aaaaaaaaaaaa', 'cccccccccccc');
    store.removeTrackIds(new Set(['bbbbbbbbbbbb']));
    expect(store.get(p.id)?.trackIds).toEqual(['cccccccccccc']);
    expect(store.find('ноч')?.id).toBe(p.id);
    await store.flush();

    const again = PlaylistStore.inDir(dir, logger);
    await again.load();
    expect(again.list().map((x) => [x.name, x.trackIds])).toEqual([['Ночь', ['cccccccccccc']]]);
    expect(again.delete(p.id)).toBe(true);
    expect(again.delete(p.id)).toBe(false);
  });

  it('повреждённый файл не затирается молча', async () => {
    await writeFile(path.join(dir, 'playlists.json'), '{oops');
    const store = PlaylistStore.inDir(dir, logger);
    await store.load();
    expect(store.list()).toEqual([]);
    expect(await readFile(path.join(dir, 'playlists.json.broken'), 'utf8')).toBe('{oops');
  });
});

describe.skipIf(!hasFfmpeg())('веб-панель', () => {
  let dir: string;
  let musicDir: string;
  let server: Server;
  let base: string;
  let library: Library;
  let playlists: PlaylistStore;
  let access: AccessResult = { ok: true };
  let connected = false;
  const events: string[] = [];
  let mp3: Buffer;
  const publicUrl = 'https://panel.example';

  const session = () =>
    `seryoga_session=${encodeURIComponent(createSession(secret, { userId: USER, name: 'Вася', avatar: null }))}`;

  async function call(
    route: string,
    init: { method?: string; body?: unknown; raw?: Buffer; headers?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = {
      cookie: session(),
      'x-seryoga': '1',
      ...init.headers,
    };
    let body: Uint8Array | string | undefined;
    if (init.raw) body = new Uint8Array(init.raw);
    else if (init.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.body);
    }
    const res = await fetch(`${base}${route}`, {
      method: init.method ?? 'GET',
      headers,
      body,
      redirect: 'manual',
    });
    return res;
  }
  const json = async (res: Response) => (await res.json()) as Record<string, unknown>;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'seryoga-web-'));
    musicDir = path.join(dir, 'music');
    await mkdir(path.join(musicDir, 'uploads', 'Альбом'), { recursive: true });
    const src = path.join(dir, 'tone.mp3');
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=1',
      src,
    ]);
    mp3 = await readFile(src);
    await writeFile(path.join(musicDir, 'Своя.mp3'), mp3);
    await writeFile(path.join(musicDir, 'uploads', 'Загрузка.mp3'), mp3);
    await writeFile(path.join(musicDir, 'uploads', 'Альбом', 'Один.mp3'), mp3);
    await writeFile(path.join(musicDir, 'uploads', 'Занято.mp3'), mp3);

    library = new Library(musicDir, logger);
    await library.rescan();
    playlists = PlaylistStore.inDir(dir, logger);
    const uploader = new Uploader({
      musicDir,
      maxBytes: 5 * 1024 * 1024,
      zipMaxBytes: 10 * 1024 * 1024,
      library,
      log: logger,
      minFreeBytes: 0,
    });
    const uploads = new UploadsManager(library, {
      removed: (ids) => {
        events.push(`removed:${[...ids].join(',')}`);
        playlists.removeTrackIds(ids);
      },
      renamed: (a, b) => {
        events.push(`renamed:${a}->${b}`);
        playlists.renameTrackId(a, b);
      },
    });
    const player: PlayerControl = {
      state: () => null,
      act: () => Promise.reject(new PlayerControlError('Бот не в голосовом канале.')),
      enqueue: (ids, mode) => {
        if (!connected) return Promise.reject(new PlayerControlError('Бот не в голосовом канале.'));
        return Promise.resolve(`${mode}:${ids.length}`);
      },
    };
    const web: WebConfig = {
      publicUrl,
      port: 0,
      host: '127.0.0.1',
      clientSecret: 'x',
      guildId: '1',
    };
    server = await createWebServer({
      web,
      secret,
      oauth: {
        authorizeUrl: (state) => `https://discord.com/oauth2/authorize?state=${state}`,
        exchange: (code) =>
          code === 'good'
            ? Promise.resolve({ id: USER, name: 'Вася', avatar: null })
            : Promise.reject(new Error('bad code')),
      },
      access: { check: () => Promise.resolve(access) },
      library,
      uploader,
      uploads,
      playlists,
      player,
      log: logger,
      publicDir: fileURLToPath(new URL('../public/', import.meta.url)),
      maxBytes: 5 * 1024 * 1024,
      zipMaxBytes: 10 * 1024 * 1024,
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    access = { ok: true };
    connected = false;
  });

  const byFile = (file: string) => library.all().find((t) => t.relPath.endsWith(file))!;

  it('страница отдаётся с CSP; без входа API отвечает 401', async () => {
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect((await fetch(`${base}/api/tracks`)).status).toBe(401);
    expect((await fetch(`${base}/../.env`)).status).toBe(404);
  });

  it('без прав DJ — 403, даже с действующей сессией', async () => {
    access = { ok: false, reason: 'Только DJ' };
    const res = await call('/api/tracks');
    expect(res.status).toBe(403);
    expect((await json(res)).error).toBe('Только DJ');
  });

  it('изменяющие запросы без заголовка или с чужого Origin отклоняются (CSRF)', async () => {
    const noHeader = await call('/api/playlists', {
      method: 'POST',
      body: { name: 'x' },
      headers: { 'x-seryoga': '' },
    });
    expect(noHeader.status).toBe(403);
    const foreign = await call('/api/playlists', {
      method: 'POST',
      body: { name: 'x' },
      headers: { origin: 'https://evil.example' },
    });
    expect(foreign.status).toBe(403);
    expect(playlists.list()).toHaveLength(0);
  });

  it('вход через Discord: state проверяется, сессия выдаётся только DJ', async () => {
    const login = await fetch(`${base}/login`, { redirect: 'manual' });
    expect(login.status).toBe(302);
    const state = /state=([0-9a-f]+)/.exec(login.headers.get('location') ?? '')?.[1];
    const stateCookie = login.headers.get('set-cookie') ?? '';
    expect(stateCookie).toContain('HttpOnly');
    expect(stateCookie).toContain('Secure');
    const cookieHeader = stateCookie.split(';')[0]!;

    const wrong = await fetch(`${base}/auth/callback?code=good&state=nope`, {
      headers: { cookie: cookieHeader },
      redirect: 'manual',
    });
    expect(wrong.status).toBe(400);

    access = { ok: false, reason: 'Вы не участник сервера.' };
    const denied = await fetch(`${base}/auth/callback?code=good&state=${state}`, {
      headers: { cookie: cookieHeader },
      redirect: 'manual',
    });
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain('Вы не участник сервера.');

    access = { ok: true };
    const ok = await fetch(`${base}/auth/callback?code=good&state=${state}`, {
      headers: { cookie: cookieHeader },
      redirect: 'manual',
    });
    expect(ok.status).toBe(302);
    const cookies = ok.headers.getSetCookie().join('\n');
    expect(cookies).toMatch(/seryoga_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax/);
  });

  it('список треков: менять можно только загруженные', async () => {
    const data = (await json(await call('/api/tracks'))) as {
      tracks: { file: string; folder: string; editable: boolean }[];
    };
    const own = data.tracks.find((t) => t.file === 'Своя.mp3');
    const up = data.tracks.find((t) => t.file === 'Один.mp3');
    expect(own).toMatchObject({ folder: '', editable: false });
    expect(up).toMatchObject({ folder: 'uploads/Альбом', editable: true });
  });

  it('прослушивание поддерживает Range', async () => {
    const res = await call(`/api/tracks/${byFile('Своя.mp3').id}/audio`, {
      headers: { range: 'bytes=0-99' },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 0-99/${mp3.length}`);
    expect((await res.arrayBuffer()).byteLength).toBe(100);
  });

  it('файлы вне uploads не удаляются и не переименовываются', async () => {
    const own = byFile('Своя.mp3');
    expect((await call(`/api/tracks/${own.id}`, { method: 'DELETE' })).status).toBe(400);
    const rename = await call(`/api/tracks/${own.id}`, { method: 'PATCH', body: { name: 'x' } });
    expect(rename.status).toBe(400);
    expect(await readdir(musicDir)).toContain('Своя.mp3');
  });

  it('переименование: новый ID, плейлисты обновляются, существующий файл не затирается', async () => {
    const t = byFile('Загрузка.mp3');
    const p = playlists.create('Тест', [t.id]);
    const busy = await call(`/api/tracks/${t.id}`, { method: 'PATCH', body: { name: 'Занято' } });
    expect(busy.status).toBe(400);
    expect((await json(busy)).error).toMatch(/уже есть/);

    const res = await call(`/api/tracks/${t.id}`, {
      method: 'PATCH',
      body: { name: '../Новое имя.mp3' },
    });
    expect(res.status).toBe(200);
    const renamed = byFile('Новое имя.mp3');
    expect(renamed.relPath).toBe('uploads/Новое имя.mp3');
    expect(library.get(t.id)).toBeUndefined();
    expect(playlists.get(p.id)?.trackIds).toEqual([renamed.id]);
    expect(events).toContain(`renamed:${t.id}->${renamed.id}`);
    playlists.delete(p.id);
  });

  it('удаление убирает файл, пустую папку альбома и трек из библиотеки', async () => {
    const t = byFile('Один.mp3');
    const res = await call(`/api/tracks/${t.id}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(library.get(t.id)).toBeUndefined();
    expect(await readdir(path.join(musicDir, 'uploads'))).not.toContain('Альбом');
    expect(events).toContain(`removed:${t.id}`);
  });

  it('загрузка MP3 потоком: проверка, сохранение в uploads, лимит размера', async () => {
    const res = await call(`/api/upload?name=${encodeURIComponent('Новая песня.mp3')}`, {
      method: 'POST',
      raw: mp3,
    });
    expect(res.status).toBe(200);
    const data = (await json(res)) as { outcomes: { ok: boolean; track?: { file: string } }[] };
    expect(data.outcomes[0]).toMatchObject({ ok: true, track: { file: 'Новая песня.mp3' } });
    expect(byFile('Новая песня.mp3')).toBeDefined();

    const garbage = await call('/api/upload?name=bad.mp3', {
      method: 'POST',
      raw: Buffer.alloc(4000, 7),
    });
    expect(((await json(garbage)) as { outcomes: { ok: boolean }[] }).outcomes[0]?.ok).toBe(false);

    // Слишком большой файл: 413 сразу, соединение закрывается, не дочитывая тело
    // (клиент может увидеть либо ответ, либо обрыв).
    const big = await call('/api/upload?name=big.mp3', {
      method: 'POST',
      raw: Buffer.alloc(6 * 1024 * 1024),
    }).then(
      (r) => r.status,
      () => 'closed',
    );
    expect([413, 'closed']).toContain(big);
    expect(library.all().some((t) => t.relPath.endsWith('big.mp3'))).toBe(false);
    const wrongType = await call('/api/upload?name=x.exe', { method: 'POST', raw: mp3 });
    expect(wrongType.status).toBe(400);
  });

  it('плейлисты через API и запуск, когда бот не в канале', async () => {
    const created = await call('/api/playlists', {
      method: 'POST',
      body: { name: 'Дорога', trackIds: [byFile('Своя.mp3').id] },
    });
    expect(created.status).toBe(200);
    const { playlist } = (await json(created)) as { playlist: { id: string } };
    const updated = await call(`/api/playlists/${playlist.id}`, {
      method: 'PUT',
      body: { trackIds: [] },
    });
    expect(updated.status).toBe(200);
    const play = await call('/api/player/enqueue', {
      method: 'POST',
      body: { playlistId: playlist.id, mode: 'replace' },
    });
    expect(play.status).toBe(409);
    connected = true;
    const add = await call('/api/player/enqueue', {
      method: 'POST',
      body: { trackIds: [byFile('Своя.mp3').id], mode: 'add' },
    });
    expect((await json(add)).message).toBe('add:1');
    expect((await call(`/api/playlists/${playlist.id}`, { method: 'DELETE' })).status).toBe(200);
  });
});
