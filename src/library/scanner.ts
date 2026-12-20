import { createHash } from 'node:crypto';
import { opendir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseFile } from 'music-metadata';
import { compare } from 'natural-orderby';
import type { Track } from './types.js';

export interface ScanLogger {
  warn(obj: object, msg: string): void;
  debug(obj: object, msg: string): void;
}

const noopLogger: ScanLogger = { warn: () => {}, debug: () => {} };

/** Сколько файлов читаем параллельно при разборе тегов (умеренно — чтобы не дёргать HDD). */
const METADATA_CONCURRENCY = 4;

export function trackIdFor(relPath: string): string {
  return createHash('sha1').update(relPath).digest('hex').slice(0, 12);
}

/** Проверяет, что `target` лежит внутри `root` (оба пути — абсолютные и нормализованные). */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export const naturalCompare = compare();

/**
 * Рекурсивно обходит папку и возвращает относительные пути MP3 (с прямыми слэшами).
 * Скрытые файлы и папки пропускаются; симлинки — только если ведут внутрь папки.
 */
export async function findMp3Files(root: string, log: ScanLogger = noopLogger): Promise<string[]> {
  const realRoot = await realpath(root);
  const result: string[] = [];
  const visitedDirs = new Set<string>([realRoot]);

  async function walk(dir: string): Promise<void> {
    let handle;
    try {
      handle = await opendir(dir);
    } catch (err) {
      log.warn({ err, dir }, 'Не удалось открыть папку');
      return;
    }
    for await (const entry of handle) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        let target: string;
        try {
          target = await realpath(full);
        } catch {
          continue; // битая ссылка
        }
        if (!isInside(realRoot, target)) {
          log.warn({ path: full }, 'Симлинк ведёт за пределы MUSIC_DIR — пропущен');
          continue;
        }
        const s = await stat(target);
        isDir = s.isDirectory();
        isFile = s.isFile();
        if (isDir) {
          if (visitedDirs.has(target)) continue; // защита от циклов
          visitedDirs.add(target);
        }
      }
      if (isDir) {
        await walk(full);
      } else if (isFile && entry.name.toLowerCase().endsWith('.mp3')) {
        result.push(path.relative(root, full).split(path.sep).join('/'));
      }
    }
  }

  await walk(root);
  return result.sort(naturalCompare);
}

function titleFromFile(relPath: string): string {
  return path.posix.basename(relPath).replace(/\.mp3$/i, '');
}

export async function readTrack(root: string, relPath: string, log: ScanLogger): Promise<Track> {
  let title: string | undefined;
  let artist: string | undefined;
  let durationSec: number | undefined;
  try {
    const meta = await parseFile(path.join(root, relPath), {
      skipCovers: true,
      skipPostHeaders: true,
      id3v23Separator: '',
    });
    title = meta.common.title?.trim() || undefined;
    artist = meta.common.artist?.trim() || undefined;
    const d = meta.format.duration;
    durationSec = d !== undefined && Number.isFinite(d) && d > 0 ? d : undefined;
  } catch (err) {
    log.debug({ err, relPath }, 'Теги не прочитаны');
  }
  const fileTitle = titleFromFile(relPath);
  const finalTitle = title ?? fileTitle;
  return {
    id: trackIdFor(relPath),
    relPath,
    title: finalTitle,
    artist,
    durationSec,
    searchKey: [finalTitle, artist ?? '', relPath].join('\n').toLowerCase(),
  };
}

/** Сканирует библиотеку: список MP3 + теги. Порядок — естественная сортировка по пути. */
export async function scanLibrary(root: string, log: ScanLogger = noopLogger): Promise<Track[]> {
  const files = await findMp3Files(root, log);
  const tracks = new Array<Track>(files.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < files.length) {
      const i = next++;
      tracks[i] = await readTrack(root, files[i]!, log);
    }
  };
  await Promise.all(Array.from({ length: Math.min(METADATA_CONCURRENCY, files.length) }, worker));
  return tracks;
}
