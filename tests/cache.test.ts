import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { logger } from '../src/logger.js';
import { OpusCache } from '../src/player/opusCache.js';
import { parseProcStat } from '../src/player/perfMonitor.js';

logger.level = 'silent';

const settle = () => new Promise((r) => setTimeout(r, 50));

describe('кэш закодированного звука', () => {
  let dir: string;
  let src: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'seryoga-cache-'));
    src = path.join(dir, 'track.mp3');
    await writeFile(src, 'mp3');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function encode(cache: OpusCache, key: string, data: string[], code: number | null) {
    const stream = new PassThrough();
    let finish!: (c: number | null) => void;
    const exit = new Promise<number | null>((r) => (finish = r));
    cache.record(key, stream, exit);
    stream.resume(); // как будто читает плеер
    for (const d of data) stream.write(d);
    await settle();
    finish(code);
    stream.end();
    await settle();
  }

  it('успешно докодированный трек попадает в кэш, при следующем поиске — попадание', async () => {
    const cache = new OpusCache(path.join(dir, 'cache'), 1024 * 1024, logger);
    const first = await cache.lookup(src);
    expect(first?.hit).toBeNull();
    await encode(cache, first!.key, ['Ogg', 'S-данные'], 0);
    const second = await cache.lookup(src);
    expect(second?.hit).toBeTruthy();
    expect(await readFile(second!.hit!, 'utf8')).toBe('OggS-данные');
  });

  it('прерванный или упавший FFmpeg не оставляет файлов', async () => {
    const cache = new OpusCache(path.join(dir, 'cache'), 1024 * 1024, logger);
    const { key } = (await cache.lookup(src))!;
    await encode(cache, key, ['часть'], null);
    await encode(cache, key, ['часть'], 1);
    expect(await readdir(path.join(dir, 'cache'))).toEqual([]);
    expect((await cache.lookup(src))?.hit).toBeNull();
  });

  it('изменённый MP3 — другой ключ', async () => {
    const cache = new OpusCache(path.join(dir, 'cache'), 1024 * 1024, logger);
    const a = await cache.lookup(src);
    await writeFile(src, 'другое содержимое');
    await utimes(src, new Date(), new Date(Date.now() + 5000));
    const b = await cache.lookup(src);
    expect(a?.key).not.toBe(b?.key);
  });

  it('при превышении лимита вытесняются давно не игравшие', async () => {
    const cache = new OpusCache(path.join(dir, 'cache'), 25, logger);
    for (const [i, name] of ['a', 'b', 'c'].entries()) {
      const f = path.join(dir, `${name}.mp3`);
      await writeFile(f, name);
      const { key } = (await cache.lookup(f))!;
      await encode(cache, key, ['x'.repeat(10)], 0);
      // разное «время последнего прослушивания»
      const files = await readdir(path.join(dir, 'cache'));
      const t = new Date(Date.now() - (10 - i) * 1000);
      for (const n of files) {
        if (!n.endsWith('.ogg')) continue;
        if (i === 0) await utimes(path.join(dir, 'cache', n), t, t);
      }
    }
    await settle();
    const left = (await readdir(path.join(dir, 'cache'))).filter((n) => n.endsWith('.ogg'));
    expect(left).toHaveLength(2);
    expect((await cache.lookup(path.join(dir, 'a.mp3')))?.hit).toBeNull();
  });

  it('лимит 0 — кэш выключен', async () => {
    const cache = new OpusCache(path.join(dir, 'cache'), 0, logger);
    expect(await cache.lookup(src)).toBeNull();
  });
});

describe('parseProcStat', () => {
  it('считает steal из строки cpu', () => {
    expect(parseProcStat('cpu  10 0 5 80 1 0 0 4 0 0\ncpu0 1 2 3\n')).toEqual({
      total: 100,
      steal: 4,
    });
    expect(parseProcStat('нет данных')).toBeNull();
  });
});

describe('кэш и битрейт', () => {
  it('разный битрейт — разные записи кэша', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'seryoga-cache-'));
    const src = path.join(dir, 'a.mp3');
    await writeFile(src, 'a');
    const a = await new OpusCache(path.join(dir, 'c'), 1024, logger, '128k').lookup(src);
    const b = await new OpusCache(path.join(dir, 'c'), 1024, logger, '96k').lookup(src);
    expect(a?.key).not.toBe(b?.key);
    await rm(dir, { recursive: true, force: true });
  });
});
