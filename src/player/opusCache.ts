import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, stat, statfs, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { Logger } from '../logger.js';

/**
 * Версия настроек кодирования: меняется вместе с параметрами FFmpeg, чтобы старый кэш
 * с другим звуком не использовался.
 */
export const OPUS_CACHE_VERSION = 'opus-c5-v1';
/** Не пишем в кэш, если на диске останется меньше этого. */
const MIN_FREE_BYTES = 1024 ** 3;

export interface CacheLookup {
  key: string;
  /** Путь к готовому файлу Ogg/Opus или null, если в кэше нет. */
  hit: string | null;
}

/**
 * Кэш уже закодированного звука (Ogg/Opus) в DATA_DIR/cache/opus.
 * При первом прослушивании звук из FFmpeg параллельно пишется на диск, при следующих
 * FFmpeg не запускается. Ключ — путь, размер и время изменения файла: заменили MP3 —
 * кэш не подходит. Старые записи вытесняются, когда кэш больше лимита.
 */
export class OpusCache {
  private ready: Promise<void> | null = null;
  private evicting: Promise<void> = Promise.resolve();

  constructor(
    readonly dir: string,
    private readonly maxBytes: number,
    private readonly log: Logger,
    /** Настройки кодирования, влияющие на звук (битрейт): разные — разные записи кэша. */
    private readonly variant = '',
  ) {}

  get enabled(): boolean {
    return this.maxBytes > 0;
  }

  async lookup(file: string): Promise<CacheLookup | null> {
    if (!this.enabled) return null;
    try {
      const s = await stat(file);
      const key = createHash('sha1')
        .update(
          `${OPUS_CACHE_VERSION}\0${this.variant}\0${file}\0${s.size}\0${Math.round(s.mtimeMs)}`,
        )
        .digest('hex');
      const cached = this.pathFor(key);
      try {
        const now = new Date();
        await utimes(cached, now, now); // отметка «недавно играл» для вытеснения
        return { key, hit: cached };
      } catch {
        return { key, hit: null };
      }
    } catch (err) {
      this.log.warn({ err }, 'Кэш звука: не удалось проверить файл');
      return null;
    }
  }

  /**
   * Пишет поток в кэш. Файл появляется, только если exit завершился кодом 0
   * (FFmpeg докодировал трек до конца); при остановке или ошибке черновик удаляется.
   */
  record(key: string, stream: Readable, exit: Promise<number | null>): void {
    if (!this.enabled) return;
    void this.doRecord(key, stream, exit).catch((err: unknown) =>
      this.log.warn({ err }, 'Кэш звука: не удалось сохранить'),
    );
  }

  private async doRecord(key: string, stream: Readable, exit: Promise<number | null>) {
    // Подписываемся на данные сразу (в том же такте), чтобы не пропустить начало потока.
    const chunks: Buffer[] = [];
    let out: ReturnType<typeof createWriteStream> | null = null;
    let failed = false;
    const onData = (chunk: Buffer) => {
      if (out) out.write(chunk);
      else chunks.push(chunk);
    };
    stream.on('data', onData);

    const tmp = path.join(this.dir, `.${key}.${randomBytes(4).toString('hex')}.tmp`);
    try {
      await this.ensureDir();
      const s = await statfs(this.dir);
      if (Number(s.bavail) * Number(s.bsize) < MIN_FREE_BYTES) {
        stream.off('data', onData);
        return;
      }
      out = createWriteStream(tmp, { flags: 'wx' });
      out.on('error', () => (failed = true));
      for (const c of chunks.splice(0)) out.write(c);
    } catch (err) {
      stream.off('data', onData);
      throw err;
    }

    const code = await exit;
    stream.off('data', onData);
    const writer = out;
    await new Promise<void>((resolve) => writer.end(resolve));
    if (code !== 0 || failed) {
      await unlink(tmp).catch(() => {});
      return;
    }
    await rename(tmp, this.pathFor(key));
    this.evicting = this.evicting.then(() => this.evict()).catch(() => {});
  }

  private pathFor(key: string): string {
    return path.join(this.dir, `${key}.ogg`);
  }

  private ensureDir(): Promise<void> {
    this.ready ??= mkdir(this.dir, { recursive: true }).then(() => undefined);
    return this.ready;
  }

  /** Удаляет давно не игравшие записи, пока кэш больше лимита. */
  private async evict(): Promise<void> {
    const names = (await readdir(this.dir)).filter((n) => n.endsWith('.ogg'));
    const files = await Promise.all(
      names.map(async (n) => {
        const p = path.join(this.dir, n);
        const s = await stat(p).catch(() => null);
        return s ? { p, size: s.size, used: s.mtimeMs } : null;
      }),
    );
    const list = files.filter((f) => f !== null).sort((a, b) => a.used - b.used);
    let total = list.reduce((sum, f) => sum + f.size, 0);
    for (const f of list) {
      if (total <= this.maxBytes) break;
      await unlink(f.p).catch(() => {});
      total -= f.size;
    }
  }
}
