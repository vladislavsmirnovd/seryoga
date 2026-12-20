import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Library } from '../src/library/library.js';
import { findMp3Files, isInside, scanLibrary, trackIdFor } from '../src/library/scanner.js';

const log = { warn: () => {}, debug: () => {} };

let base: string;
let root: string;
let outside: string;

beforeAll(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'seryoga-test-'));
  root = path.join(base, 'music');
  outside = path.join(base, 'outside');
  await mkdir(path.join(root, 'Album', 'CD 1'), { recursive: true });
  await mkdir(path.join(root, '.hidden'), { recursive: true });
  await mkdir(outside, { recursive: true });
  const files = [
    'Album/10 Ten.mp3',
    'Album/2 Two.mp3',
    'Album/1 One.MP3',
    'Album/CD 1/track.mp3',
    'Song Name.mp3',
    'notes.txt',
    'cover.jpg',
    '.secret.mp3',
    '.hidden/inside.mp3',
  ];
  for (const f of files) await writeFile(path.join(root, f), 'not really an mp3');
  await writeFile(path.join(outside, 'leak.mp3'), 'x');
  await symlink(path.join(outside, 'leak.mp3'), path.join(root, 'leak.mp3'));
  await symlink(outside, path.join(root, 'outside-dir'));
  await symlink(path.join(root, 'Song Name.mp3'), path.join(root, 'Link to song.mp3'));
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('findMp3Files', () => {
  it('находит .mp3 без учёта регистра, пропускает скрытые и чужие форматы', async () => {
    const files = await findMp3Files(root, log);
    expect(files).toContain('Album/1 One.MP3');
    expect(files).not.toContain('notes.txt');
    expect(files.some((f) => f.includes('hidden') || f.includes('secret'))).toBe(false);
  });

  it('естественная сортировка по пути: 2 раньше 10', async () => {
    const files = await findMp3Files(root, log);
    const album = files.filter((f) => /^Album\/\d/.test(f));
    expect(album).toEqual(['Album/1 One.MP3', 'Album/2 Two.mp3', 'Album/10 Ten.mp3']);
  });

  it('симлинки за пределы папки пропускаются, внутренние — учитываются', async () => {
    const files = await findMp3Files(root, log);
    expect(files).not.toContain('leak.mp3');
    expect(files.some((f) => f.startsWith('outside-dir'))).toBe(false);
    expect(files).toContain('Link to song.mp3');
  });
});

describe('scanLibrary', () => {
  it('ID — 12 символов SHA-1 от относительного пути и стабилен', async () => {
    const a = await scanLibrary(root, log);
    const b = await scanLibrary(root, log);
    const song = a.find((t) => t.relPath === 'Song Name.mp3')!;
    expect(song.id).toBe(trackIdFor('Song Name.mp3'));
    expect(song.id).toMatch(/^[0-9a-f]{12}$/);
    expect(a.map((t) => t.id)).toEqual(b.map((t) => t.id));
  });

  it('без тегов название берётся из имени файла', async () => {
    const tracks = await scanLibrary(root, log);
    const t = tracks.find((x) => x.relPath === 'Album/1 One.MP3')!;
    expect(t.title).toBe('1 One');
    expect(t.artist).toBeUndefined();
  });
});

describe('Library', () => {
  it('поиск по подстроке без учёта регистра', async () => {
    const lib = new Library(root, log);
    await lib.rescan();
    expect(lib.search('song').map((t) => t.relPath)).toEqual(['Link to song.mp3', 'Song Name.mp3']);
    expect(lib.search('ALBUM cd').map((t) => t.relPath)).toEqual(['Album/CD 1/track.mp3']);
    expect(lib.search('', 2)).toHaveLength(2);
  });

  it('resolve: по ID или по тексту', async () => {
    const lib = new Library(root, log);
    await lib.rescan();
    const id = trackIdFor('Album/2 Two.mp3');
    expect(lib.resolve(id)?.relPath).toBe('Album/2 Two.mp3');
    expect(lib.resolve('ten')?.relPath).toBe('Album/10 Ten.mp3');
    expect(lib.resolve('нет такого')).toBeUndefined();
  });

  it('resolvePlayablePath не выпускает за пределы MUSIC_DIR', async () => {
    const lib = new Library(root, log);
    await lib.rescan();
    const t = lib.resolve('Song Name')!;
    await expect(lib.resolvePlayablePath(t)).resolves.toMatch(/Song Name\.mp3$/);
    const evil = { ...t, relPath: '../outside/leak.mp3' };
    await expect(lib.resolvePlayablePath(evil)).rejects.toThrow(/вне MUSIC_DIR/);
    const viaLink = { ...t, relPath: 'leak.mp3' };
    await expect(lib.resolvePlayablePath(viaLink)).rejects.toThrow(/за пределы/);
  });

  it('исчезнувший файл даёт ошибку', async () => {
    const lib = new Library(root, log);
    await lib.rescan();
    const t = { ...lib.resolve('Song Name')!, relPath: 'gone.mp3' };
    await expect(lib.resolvePlayablePath(t)).rejects.toThrow();
  });

  it('rescan сообщает о добавленных и удалённых', async () => {
    const lib = new Library(root, log);
    const first = await lib.rescan();
    expect(first.added).toBe(first.total);
    await writeFile(path.join(root, 'new.mp3'), 'x');
    await rm(path.join(root, 'Album/2 Two.mp3'));
    const second = await lib.rescan();
    expect(second.added).toBe(1);
    expect(second.removed).toEqual([trackIdFor('Album/2 Two.mp3')]);
  });
});

describe('isInside', () => {
  it('проверяет вложенность путей', () => {
    expect(isInside('/srv/music', '/srv/music/a.mp3')).toBe(true);
    expect(isInside('/srv/music', '/srv/music')).toBe(false);
    expect(isInside('/srv/music', '/srv/music-other/a.mp3')).toBe(false);
    expect(isInside('/srv/music', '/srv/a.mp3')).toBe(false);
  });
});
