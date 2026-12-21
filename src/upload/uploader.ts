import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { link, mkdir, rmdir, stat, statfs, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { Library } from '../library/library.js';
import type { Track } from '../library/types.js';
import type { Logger } from '../logger.js';
import { extractMp3s, ZipError } from './zip.js';

const execFileAsync = promisify(execFile);

/** Папка внутри MUSIC_DIR, куда попадают загрузки. */
export const UPLOAD_SUBDIR = 'uploads';
/** Сколько места должно остаться на диске после загрузки. */
const MIN_FREE_BYTES = 1024 ** 3;
/** Откуда разрешено скачивать вложения. */
const DISCORD_CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const DOWNLOAD_TIMEOUT_MS = 300_000;
/** Сколько MP3 можно извлечь из одного архива. */
const MAX_ZIP_FILES = 200;

export interface UploadInput {
  name: string;
  size: number;
  /** Вложение Discord: скачивается только с CDN Discord. */
  url?: string;
  /** Тело запроса из веб-панели: читается потоком, размер ограничивается по ходу. */
  body?: Readable;
}

export type UploadOutcome =
  { ok: true; name: string; track: Track } | { ok: false; name: string; reason: string };

export interface UploadReport {
  outcomes: UploadOutcome[];
  /** Общие замечания (пропущенные файлы архива и т. п.). */
  notes: string[];
}

export class UploadError extends Error {}

/**
 * Безопасное имя файла: без путей, управляющих и запрещённых символов, без ведущих точек.
 * Кириллица и пробелы сохраняются.
 */
export function sanitizeFileName(original: string): string {
  const base = original
    .split(/[\\/]/)
    .pop()!
    .replace(/\.mp3$/i, '');
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 100)
    .trim();
  return `${cleaned || 'track'}.mp3`;
}

/** Проверяет через ffprobe, что файл — MP3 со звуком и ненулевой длительностью. */
export async function verifyMp3(file: string): Promise<{ durationSec: number }> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=format_name,duration:stream=codec_type,codec_name',
        '-of',
        'json',
        file,
      ],
      { timeout: 30_000 },
    ));
  } catch {
    throw new UploadError('файл повреждён или это не аудио');
  }
  const info = JSON.parse(stdout) as {
    format?: { format_name?: string; duration?: string };
    streams?: { codec_type?: string; codec_name?: string }[];
  };
  const isMp3 = (info.format?.format_name ?? '').split(',').includes('mp3');
  const audio = info.streams?.some((s) => s.codec_type === 'audio' && s.codec_name === 'mp3');
  const duration = Number(info.format?.duration);
  if (!isMp3 || !audio) throw new UploadError('это не MP3 (проверено по содержимому)');
  if (!Number.isFinite(duration) || duration <= 0) throw new UploadError('в файле нет звука');
  return { durationSec: duration };
}

export interface UploaderOptions {
  musicDir: string;
  /** Лимит одного MP3 (в том числе внутри архива). */
  maxBytes: number;
  /** Лимит ZIP-архива и суммарного размера распакованных MP3. */
  zipMaxBytes: number;
  library: Library;
  log: Logger;
  /** Для тестов: разрешённые хосты для скачивания. */
  allowedHosts?: ReadonlySet<string>;
  /** Для тестов: минимальный остаток свободного места. */
  minFreeBytes?: number;
}

/** Загрузка MP3 и ZIP с MP3 (из Discord или веб-панели) в MUSIC_DIR/uploads. Загрузки идут по одной. */
export class Uploader {
  readonly dir: string;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: UploaderOptions) {
    this.dir = path.join(opts.musicDir, UPLOAD_SUBDIR);
  }

  get maxMb(): number {
    return Math.round(this.opts.maxBytes / 1024 ** 2);
  }

  get zipMaxMb(): number {
    return Math.round(this.opts.zipMaxBytes / 1024 ** 2);
  }

  /** Загружает вложения по очереди; onStatus сообщает о ходе работы. */
  uploadAll(inputs: UploadInput[], onStatus?: (text: string) => void): Promise<UploadReport> {
    const run = async () => {
      const report: UploadReport = { outcomes: [], notes: [] };
      for (const [n, input] of inputs.entries()) {
        const prefix = inputs.length > 1 ? `${n + 1} из ${inputs.length}: ` : '';
        onStatus?.(`⏳ ${prefix}загружаю ${input.name}…`);
        const r = isZipName(input.name)
          ? await this.uploadZip(input, (t) => onStatus?.(`⏳ ${prefix}${t}`))
          : { outcomes: [await this.uploadMp3(input)], notes: [] };
        report.outcomes.push(...r.outcomes);
        report.notes.push(...r.notes);
      }
      return report;
    };
    const job = this.chain.then(run, run);
    this.chain = job.catch(() => {});
    return job;
  }

  private async uploadMp3(input: UploadInput): Promise<UploadOutcome> {
    const name = input.name;
    let tmp: string | undefined;
    try {
      this.precheck(input, this.opts.maxBytes, `больше ${this.maxMb} МБ`);
      await mkdir(this.dir, { recursive: true });
      await this.checkFreeSpace(input.size);
      tmp = this.tmpPath(this.dir);
      await this.download(input, tmp, this.opts.maxBytes, `больше ${this.maxMb} МБ`);
      await verifyMp3(tmp);
      const relPath = await this.place(tmp, this.dir, UPLOAD_SUBDIR, sanitizeFileName(name));
      tmp = undefined;
      const [track] = await this.addToLibrary([relPath]);
      if (!track) throw new UploadError('файл сохранён, но не попал в библиотеку');
      this.opts.log.info({ relPath, trackId: track.id, size: input.size }, 'Загружен трек');
      return { ok: true, name, track };
    } catch (err) {
      return { ok: false, name, reason: this.reasonOf(err, name) };
    } finally {
      if (tmp) await unlink(tmp).catch(() => {});
    }
  }

  private async uploadZip(
    input: UploadInput,
    onStatus: (text: string) => void,
  ): Promise<UploadReport> {
    const name = input.name;
    const report: UploadReport = { outcomes: [], notes: [] };
    let zipTmp: string | undefined;
    let albumDir: string | undefined;
    const relPaths: { name: string; relPath: string }[] = [];
    try {
      this.precheck(input, this.opts.zipMaxBytes, `архив больше ${this.zipMaxMb} МБ`);
      await mkdir(this.dir, { recursive: true });
      await this.checkFreeSpace(input.size);
      zipTmp = this.tmpPath(this.dir);
      await this.download(input, zipTmp, this.opts.zipMaxBytes, `архив больше ${this.zipMaxMb} МБ`);
      // Каждый архив — в свою папку uploads/<имя архива>.
      const albumName = await this.makeAlbumDir(
        sanitizeFileName(name.replace(/\.zip$/i, '')).replace(/\.mp3$/, ''),
      );
      albumDir = path.join(this.dir, albumName);
      const dir = albumDir;
      const relDir = `${UPLOAD_SUBDIR}/${albumName}`;
      let freeChecked = 0;
      const summary = await extractMp3s(
        zipTmp,
        {
          maxEntryBytes: this.opts.maxBytes,
          maxTotalBytes: this.opts.zipMaxBytes,
          maxFiles: MAX_ZIP_FILES,
        },
        () => this.tmpPath(dir),
        async (fileName, tmp) => {
          onStatus(`распаковываю ${name}: ${relPaths.length + 1}…`);
          try {
            const { size } = await stat(tmp);
            freeChecked += size;
            await this.checkFreeSpace(0);
            await verifyMp3(tmp);
            const relPath = await this.place(tmp, dir, relDir, sanitizeFileName(fileName));
            relPaths.push({ name: fileName, relPath });
          } catch (err) {
            report.outcomes.push({
              ok: false,
              name: fileName,
              reason: this.reasonOf(err, fileName),
            });
          } finally {
            await unlink(tmp).catch(() => {});
          }
        },
      );
      for (const e of summary.errors) report.outcomes.push({ ok: false, ...e });
      if (summary.skippedOther > 0) {
        report.notes.push(`${name}: пропущено файлов не MP3 — ${summary.skippedOther}`);
      }
      if (summary.truncated) report.notes.push(`${name}: ${summary.truncated}`);
      if (summary.mp3Count === 0) {
        report.outcomes.push({ ok: false, name, reason: 'в архиве нет MP3' });
      }
      const tracks = await this.addToLibrary(relPaths.map((r) => r.relPath));
      const byPath = new Map(tracks.map((t) => [t.relPath, t]));
      for (const r of relPaths) {
        const track = byPath.get(r.relPath);
        if (track) report.outcomes.push({ ok: true, name: r.name, track });
      }
      this.opts.log.info(
        { zip: name, dir: relDir, added: tracks.length, bytes: freeChecked },
        'Распакован архив',
      );
    } catch (err) {
      report.outcomes.push({ ok: false, name, reason: this.reasonOf(err, name) });
    } finally {
      if (zipTmp) await unlink(zipTmp).catch(() => {});
      // Пустую папку архива не оставляем.
      if (albumDir && relPaths.length === 0) await rmdir(albumDir).catch(() => {});
    }
    return report;
  }

  private reasonOf(err: unknown, name: string): string {
    if (err instanceof UploadError || err instanceof ZipError) return err.message;
    this.opts.log.error({ err, name }, 'Ошибка загрузки');
    return 'не удалось сохранить файл';
  }

  private async addToLibrary(relPaths: string[]): Promise<Track[]> {
    if (relPaths.length === 0) return [];
    await this.opts.library.addFiles(relPaths);
    return relPaths
      .map((p) => this.opts.library.all().find((t) => t.relPath === p))
      .filter((t): t is Track => t !== undefined);
  }

  /** Скрытый временный файл без расширения .mp3 — сканер его не увидит. */
  private tmpPath(dir: string): string {
    return path.join(dir, `.upload-${randomBytes(6).toString('hex')}.tmp`);
  }

  private precheck(input: UploadInput, maxBytes: number, tooBig: string): void {
    if (!/\.(mp3|zip)$/i.test(input.name)) throw new UploadError('нужен файл .mp3 или .zip');
    if (input.size > maxBytes) throw new UploadError(tooBig);
    if (input.body) return;
    let url: URL;
    try {
      url = new URL(input.url ?? '');
    } catch {
      throw new UploadError('неверная ссылка на вложение');
    }
    const hosts = this.opts.allowedHosts ?? DISCORD_CDN_HOSTS;
    const protocolOk =
      url.protocol === 'https:' || (this.opts.allowedHosts && url.protocol === 'http:');
    if (!protocolOk || !hosts.has(url.hostname)) {
      throw new UploadError('скачивать можно только вложения Discord');
    }
  }

  private async checkFreeSpace(size: number): Promise<void> {
    const s = await statfs(this.dir);
    const free = Number(s.bavail) * Number(s.bsize);
    if (free - size < (this.opts.minFreeBytes ?? MIN_FREE_BYTES)) {
      throw new UploadError('на сервере заканчивается место');
    }
  }

  private async download(
    input: UploadInput,
    dest: string,
    max: number,
    tooBig: string,
  ): Promise<void> {
    let body: Readable;
    if (input.body) {
      body = input.body;
    } else {
      const res = await fetch(input.url ?? '', {
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (!res.ok || !res.body) throw new UploadError(`Discord не отдал файл (HTTP ${res.status})`);
      body = Readable.fromWeb(res.body);
    }
    let received = 0;
    body.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > max) body.destroy(new UploadError(tooBig));
    });
    await pipeline(body, createWriteStream(dest, { flags: 'wx' }));
  }

  /** Создаёт папку под свободным именем: «Альбом», «Альбом (2)»… */
  private async makeAlbumDir(base: string): Promise<string> {
    for (let n = 1; n < 1000; n++) {
      const candidate = n === 1 ? base : `${base} (${n})`;
      try {
        await mkdir(path.join(this.dir, candidate));
        return candidate;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
    throw new UploadError('слишком много папок с таким именем');
  }

  /** Атомарно кладёт файл под свободным именем: «Имя.mp3», «Имя (2).mp3»… */
  private async place(tmp: string, dir: string, relDir: string, fileName: string): Promise<string> {
    const base = fileName.replace(/\.mp3$/i, '');
    for (let n = 1; n < 1000; n++) {
      const candidate = n === 1 ? `${base}.mp3` : `${base} (${n}).mp3`;
      try {
        await link(tmp, path.join(dir, candidate)); // не перезаписывает существующий
        await unlink(tmp);
        return `${relDir}/${candidate}`;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
    throw new UploadError('слишком много файлов с таким именем');
  }
}

export function isZipName(name: string): boolean {
  return /\.zip$/i.test(name);
}
