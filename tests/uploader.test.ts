import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Library } from '../src/library/library.js';
import { logger } from '../src/logger.js';
import { sanitizeFileName, Uploader, verifyMp3 } from '../src/upload/uploader.js';
import { decodeZipName, isJunkPath } from '../src/upload/zip.js';
import { makeZip } from './helpers/zip.js';

logger.level = 'silent';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('sanitizeFileName', () => {
  it('убирает пути, запрещённые символы и ведущие точки', () => {
    expect(sanitizeFileName('../../etc/passwd.mp3')).toBe('passwd.mp3');
    expect(sanitizeFileName('..\\..\\win.MP3')).toBe('win.mp3');
    expect(sanitizeFileName('.hidden.mp3')).toBe('hidden.mp3');
    expect(sanitizeFileName('a<b>c:"d|e?f*.mp3')).toBe('abcdef.mp3');
    expect(sanitizeFileName('Кино  —   Группа крови.mp3')).toBe('Кино — Группа крови.mp3');
    expect(sanitizeFileName('....mp3')).toBe('track.mp3');
    expect(sanitizeFileName(`${'я'.repeat(300)}.mp3`)).toHaveLength(104);
  });
});

describe('имена файлов в ZIP', () => {
  it('UTF-8 по флагу, UTF-8 без флага (macOS) и CP866 (русская Windows)', () => {
    expect(decodeZipName(Buffer.from('Песня.mp3'), 0x800)).toBe('Песня.mp3');
    expect(decodeZipName(Buffer.from('Песня.mp3'), 0)).toBe('Песня.mp3');
    const cp866 = Buffer.from([0x8f, 0xa5, 0xe1, 0xad, 0xef, 0x2e, 0x6d, 0x70, 0x33]);
    expect(decodeZipName(cp866, 0)).toBe('Песня.mp3');
  });

  it('поле Info-ZIP Unicode Path важнее имени в заголовке', () => {
    const data = Buffer.concat([Buffer.from([1, 0, 0, 0, 0]), Buffer.from('Имя.mp3')]);
    expect(decodeZipName(Buffer.from('???.mp3'), 0, [{ id: 0x7075, data }])).toBe('Имя.mp3');
  });

  it('служебные файлы распознаются', () => {
    expect(isJunkPath('__MACOSX/a/._b.mp3')).toBe(true);
    expect(isJunkPath('a/.DS_Store')).toBe(true);
    expect(isJunkPath('a/b.mp3')).toBe(false);
  });
});

describe.skipIf(!hasFfmpeg())('Uploader', () => {
  let dir: string;
  let server: Server;
  let baseUrl: string;
  const files = new Map<string, Buffer>();

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'seryoga-upload-'));
    const src = path.join(dir, 'src.mp3');
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-metadata',
      'title=Проба',
      '-metadata',
      'artist=Тест',
      src,
    ]);
    const wav = path.join(dir, 'src.wav');
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=1',
      wav,
    ]);
    files.set('/good.mp3', await readFile(src));
    files.set('/garbage.mp3', Buffer.alloc(5000, 7));
    files.set('/wav.mp3', await readFile(wav));
    server = createServer((req, res) => {
      const body = files.get(req.url ?? '');
      if (!body) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-length': body.length }).end(body);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  async function setup(maxBytes = 10 * 1024 * 1024) {
    const musicDir = await mkdtemp(path.join(dir, 'music-'));
    await writeFile(path.join(musicDir, 'old.mp3'), 'x');
    const library = new Library(musicDir, logger);
    await library.rescan();
    const uploader = new Uploader({
      musicDir,
      maxBytes,
      zipMaxBytes: maxBytes * 3,
      library,
      log: logger,
      allowedHosts: new Set(['127.0.0.1']),
      minFreeBytes: 0,
    });
    return { musicDir, library, uploader };
  }

  it('настоящий MP3 сохраняется в uploads и сразу появляется в библиотеке', async () => {
    const { musicDir, library, uploader } = await setup();
    const {
      outcomes: [r],
    } = await uploader.uploadAll([{ name: 'Моя песня.mp3', url: `${baseUrl}/good.mp3`, size: 1 }]);
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.track.relPath).toBe('uploads/Моя песня.mp3');
    expect(r.track.title).toBe('Проба');
    expect(library.get(r.track.id)).toBeDefined();
    expect(await readdir(path.join(musicDir, 'uploads'))).toEqual(['Моя песня.mp3']);
  });

  it('одинаковое имя не перезаписывает файл', async () => {
    const { musicDir, uploader } = await setup();
    const input = { name: 'dup.mp3', url: `${baseUrl}/good.mp3`, size: 1 };
    const { outcomes: results } = await uploader.uploadAll([input, input]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect((await readdir(path.join(musicDir, 'uploads'))).sort()).toEqual([
      'dup (2).mp3',
      'dup.mp3',
    ]);
  });

  it('мусор и не-MP3 с расширением .mp3 отклоняются, временные файлы удаляются', async () => {
    const { musicDir, uploader, library } = await setup();
    const { outcomes: results } = await uploader.uploadAll([
      { name: 'fake.mp3', url: `${baseUrl}/garbage.mp3`, size: 1 },
      { name: 'wav.mp3', url: `${baseUrl}/wav.mp3`, size: 1 },
    ]);
    expect(results.map((r) => r.ok)).toEqual([false, false]);
    expect(await readdir(path.join(musicDir, 'uploads'))).toEqual([]);
    expect(library.size).toBe(1);
  });

  it('проверяет расширение, размер и источник', async () => {
    const { uploader } = await setup(100);
    const {
      outcomes: [ext, big, foreign, lying],
    } = await uploader.uploadAll([
      { name: 'song.wav', url: `${baseUrl}/good.mp3`, size: 1 },
      { name: 'big.mp3', url: `${baseUrl}/good.mp3`, size: 101 },
      { name: 'x.mp3', url: 'https://example.com/x.mp3', size: 1 },
      { name: 'lying.mp3', url: `${baseUrl}/good.mp3`, size: 1 }, // размер занижен
    ]);
    expect(ext).toMatchObject({ ok: false, reason: 'нужен файл .mp3 или .zip' });
    expect(big).toMatchObject({ ok: false });
    expect(foreign).toMatchObject({ ok: false, reason: 'скачивать можно только вложения Discord' });
    expect(lying).toMatchObject({ ok: false });
  });

  it('ZIP: MP3 распаковываются в отдельную папку, мусор и служебные файлы пропускаются', async () => {
    const mp3 = files.get('/good.mp3')!;
    files.set(
      '/album.zip',
      makeZip([
        { name: 'Альбом/01 Первая.mp3', data: mp3 },
        { name: 'Альбом/02 Вторая.MP3', data: mp3 },
        { name: 'Альбом/cover.jpg', data: Buffer.from('jpg') },
        { name: 'Альбом/readme.txt', data: Buffer.from('hi') },
        { name: '__MACOSX/Альбом/._01 Первая.mp3', data: Buffer.from('junk') },
        { name: '../../evil.mp3', data: mp3 }, // путь наружу — пропускается целиком
        { name: 'broken.mp3', data: Buffer.alloc(3000, 1) },
      ]),
    );
    const { musicDir, uploader, library } = await setup();
    const report = await uploader.uploadAll([
      { name: 'Мой альбом.zip', url: `${baseUrl}/album.zip`, size: 1 },
    ]);
    const ok = report.outcomes.filter((r) => r.ok);
    const failed = report.outcomes.filter((r) => !r.ok);
    expect(ok.map((r) => r.ok && r.track.relPath).sort()).toEqual([
      'uploads/Мой альбом/01 Первая.mp3',
      'uploads/Мой альбом/02 Вторая.mp3',
    ]);
    expect(failed.map((r) => r.name)).toEqual(['broken.mp3']);
    expect(report.notes).toEqual(['Мой альбом.zip: пропущено файлов не MP3 — 2']);
    expect(library.size).toBe(3);
    // Ничего не вышло за пределы uploads и не осталось временных файлов.
    expect((await readdir(musicDir)).sort()).toEqual(['old.mp3', 'uploads']);
    expect((await readdir(path.join(musicDir, 'uploads', 'Мой альбом'))).sort()).toEqual([
      '01 Первая.mp3',
      '02 Вторая.mp3',
    ]);
  });

  it('ZIP: повторная загрузка — новая папка; без MP3 — ошибка без пустой папки', async () => {
    const mp3 = files.get('/good.mp3')!;
    files.set('/one.zip', makeZip([{ name: 'a.mp3', data: mp3 }]));
    files.set('/empty.zip', makeZip([{ name: 'notes.txt', data: Buffer.from('x') }]));
    files.set('/notzip.zip', Buffer.from('definitely not a zip'));
    const { musicDir, uploader } = await setup();
    await uploader.uploadAll([
      { name: 'one.zip', url: `${baseUrl}/one.zip`, size: 1 },
      { name: 'one.zip', url: `${baseUrl}/one.zip`, size: 1 },
    ]);
    const { outcomes } = await uploader.uploadAll([
      { name: 'empty.zip', url: `${baseUrl}/empty.zip`, size: 1 },
      { name: 'notzip.zip', url: `${baseUrl}/notzip.zip`, size: 1 },
    ]);
    expect(outcomes).toEqual([
      { ok: false, name: 'empty.zip', reason: 'в архиве нет MP3' },
      { ok: false, name: 'notzip.zip', reason: 'архив повреждён или это не ZIP' },
    ]);
    expect((await readdir(path.join(musicDir, 'uploads'))).sort()).toEqual(['one', 'one (2)']);
  });

  it('ZIP-бомба: распаковка останавливается по суммарному лимиту, большой архив не качается', async () => {
    const MB = 1024 * 1024;
    // Каждый файл сжимается в несколько КБ, но распаковывается в 3 МБ.
    const bomb = Array.from({ length: 5 }, (_, n) => ({
      name: `${n}.mp3`,
      data: Buffer.alloc(3 * MB),
      deflate: true,
    }));
    files.set('/bomb.zip', makeZip(bomb));
    files.set('/big.zip', Buffer.alloc(2 * MB));
    const musicDir = await mkdtemp(path.join(dir, 'music-'));
    const uploader = new Uploader({
      musicDir,
      maxBytes: 4 * MB,
      zipMaxBytes: 1 * MB + 5 * MB, // ≈ два файла по 3 МБ
      library: new Library(musicDir, logger),
      log: logger,
      allowedHosts: new Set(['127.0.0.1']),
      minFreeBytes: 0,
    });
    const report = await uploader.uploadAll([
      { name: 'bomb.zip', url: `${baseUrl}/bomb.zip`, size: 1 },
    ]);
    expect(report.notes).toContain(
      'bomb.zip: архив слишком большой после распаковки — остальные файлы пропущены',
    );
    expect(report.outcomes.filter((r) => !r.ok).length).toBeLessThanOrEqual(2);

    const small = new Uploader({
      musicDir,
      maxBytes: MB,
      zipMaxBytes: MB,
      library: new Library(musicDir, logger),
      log: logger,
      allowedHosts: new Set(['127.0.0.1']),
      minFreeBytes: 0,
    });
    const big = await small.uploadAll([{ name: 'big.zip', url: `${baseUrl}/big.zip`, size: 1 }]);
    expect(big.outcomes[0]).toMatchObject({ ok: false, reason: 'архив больше 1 МБ' });
  });

  it('verifyMp3 принимает MP3 и отвергает мусор', async () => {
    const good = path.join(dir, 'src.mp3');
    const { durationSec } = await verifyMp3(good);
    expect(durationSec).toBeGreaterThan(0.5);
    const bad = path.join(dir, 'bad.mp3');
    await writeFile(bad, 'not audio');
    await expect(verifyMp3(bad)).rejects.toThrow();
  });
});
