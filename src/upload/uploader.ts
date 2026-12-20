import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { link, mkdir, statfs, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { Library } from '../library/library.js';
import type { Track } from '../library/types.js';
import type { Logger } from '../logger.js';

const execFileAsync = promisify(execFile);

/** Папка внутри MUSIC_DIR, куда попадают загрузки. */
export const UPLOAD_SUBDIR = 'uploads';
/** Сколько места должно остаться на диске после загрузки. */
const MIN_FREE_BYTES = 1024 ** 3;
/** Откуда разрешено скачивать вложения. */
const DISCORD_CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const DOWNLOAD_TIMEOUT_MS = 120_000;

export interface UploadInput {
  name: string;
  url: string;
  size: number;
}

export type UploadOutcome =
  { ok: true; name: string; track: Track } | { ok: false; name: string; reason: string };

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
  maxBytes: number;
  library: Library;
  log: Logger;
  /** Для тестов: разрешённые хосты для скачивания. */
  allowedHosts?: ReadonlySet<string>;
  /** Для тестов: минимальный остаток свободного места. */
  minFreeBytes?: number;
}

/** Загрузка MP3 из вложений Discord в MUSIC_DIR/uploads. Загрузки идут по одной. */
export class Uploader {
  readonly dir: string;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: UploaderOptions) {
    this.dir = path.join(opts.musicDir, UPLOAD_SUBDIR);
  }

  get maxMb(): number {
    return Math.round(this.opts.maxBytes / 1024 ** 2);
  }

  /** Загружает файлы по очереди; onProgress вызывается перед каждым файлом. */
  uploadAll(
    inputs: UploadInput[],
    onProgress?: (index: number, total: number) => Promise<void> | void,
  ): Promise<UploadOutcome[]> {
    const run = async () => {
      const results: UploadOutcome[] = [];
      for (const [n, input] of inputs.entries()) {
        await onProgress?.(n, inputs.length);
        results.push(await this.uploadOne(input));
      }
      return results;
    };
    const job = this.chain.then(run, run);
    this.chain = job.catch(() => {});
    return job;
  }

  private async uploadOne(input: UploadInput): Promise<UploadOutcome> {
    const name = input.name;
    let tmp: string | undefined;
    try {
      this.precheck(input);
      await mkdir(this.dir, { recursive: true });
      await this.checkFreeSpace(input.size);
      // Временный файл скрыт и не .mp3 — сканер его не увидит.
      tmp = path.join(this.dir, `.upload-${randomBytes(6).toString('hex')}.tmp`);
      await this.download(input.url, tmp);
      await verifyMp3(tmp);
      const relPath = await this.place(tmp, sanitizeFileName(name));
      tmp = undefined;
      const [track] = await this.opts.library.addFiles([relPath]);
      const finalTrack = track ?? this.opts.library.all().find((t) => t.relPath === relPath);
      if (!finalTrack) throw new UploadError('файл сохранён, но не попал в библиотеку');
      this.opts.log.info({ relPath, trackId: finalTrack.id, size: input.size }, 'Загружен трек');
      return { ok: true, name, track: finalTrack };
    } catch (err) {
      const reason = err instanceof UploadError ? err.message : 'не удалось сохранить файл';
      if (!(err instanceof UploadError)) this.opts.log.error({ err, name }, 'Ошибка загрузки');
      return { ok: false, name, reason };
    } finally {
      if (tmp) await unlink(tmp).catch(() => {});
    }
  }

  private precheck(input: UploadInput): void {
    if (!/\.mp3$/i.test(input.name)) throw new UploadError('нужен файл .mp3');
    if (input.size > this.opts.maxBytes) {
      throw new UploadError(`больше ${this.maxMb} МБ`);
    }
    let url: URL;
    try {
      url = new URL(input.url);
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

  private async download(url: string, dest: string): Promise<void> {
    const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok || !res.body) throw new UploadError(`Discord не отдал файл (HTTP ${res.status})`);
    const max = this.opts.maxBytes;
    let received = 0;
    const body = Readable.fromWeb(res.body);
    body.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > max) body.destroy(new UploadError(`больше ${this.maxMb} МБ`));
    });
    await pipeline(body, createWriteStream(dest, { flags: 'wx' }));
  }

  /** Атомарно кладёт файл под свободным именем: «Имя.mp3», «Имя (2).mp3»… */
  private async place(tmp: string, fileName: string): Promise<string> {
    const base = fileName.replace(/\.mp3$/i, '');
    for (let n = 1; n < 1000; n++) {
      const candidate = n === 1 ? `${base}.mp3` : `${base} (${n}).mp3`;
      try {
        await link(tmp, path.join(this.dir, candidate)); // не перезаписывает существующий
        await unlink(tmp);
        return `${UPLOAD_SUBDIR}/${candidate}`;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
    throw new UploadError('слишком много файлов с таким именем');
  }
}
