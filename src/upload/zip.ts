import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';

export interface ZipLimits {
  /** Максимальный размер одного MP3 после распаковки. */
  maxEntryBytes: number;
  /** Максимальный суммарный размер MP3 после распаковки (защита от ZIP-бомб). */
  maxTotalBytes: number;
  /** Максимальное число MP3 в архиве. */
  maxFiles: number;
}

export interface ZipSummary {
  /** Сколько MP3 нашлось в архиве (включая отклонённые). */
  mp3Count: number;
  /** Сколько файлов других типов пропущено. */
  skippedOther: number;
  /** MP3, которые не удалось извлечь, с причиной. */
  errors: { name: string; reason: string }[];
  /** Архив обработан не целиком из-за лимитов. */
  truncated: string | undefined;
}

const utf8Strict = new TextDecoder('utf-8', { fatal: true });
const cp866 = new TextDecoder('ibm866');
const UNICODE_PATH_EXTRA_FIELD = 0x7075;
const UTF8_FLAG = 0x800;

/**
 * Имя файла в ZIP. Флаг UTF-8 или поле Info-ZIP Unicode Path → UTF-8; иначе пробуем UTF-8
 * (архивы с macOS), затем CP866 (русская Windows).
 */
export function decodeZipName(
  raw: Buffer,
  flags: number,
  extraFields: readonly { id: number; data: Buffer }[] = [],
): string {
  if (flags & UTF8_FLAG) return raw.toString('utf8');
  const unicode = extraFields.find((f) => f.id === UNICODE_PATH_EXTRA_FIELD);
  if (unicode && unicode.data.length > 5 && unicode.data[0] === 1) {
    return unicode.data.subarray(5).toString('utf8');
  }
  try {
    return utf8Strict.decode(raw);
  } catch {
    return cp866.decode(raw);
  }
}

/** Служебные и скрытые файлы архива (папки macOS, .DS_Store и т. п.). */
export function isJunkPath(name: string): boolean {
  return name
    .split('/')
    .some((seg) => seg.startsWith('.') || seg === '__MACOSX' || seg === 'Thumbs.db');
}

/**
 * Обходит архив и извлекает MP3 по одному во временные файлы. Для каждого вызывает
 * `handle(имя файла без пути, временный путь)`; что делать с файлом дальше, решает он.
 */
export async function extractMp3s(
  zipPath: string,
  limits: ZipLimits,
  tmpPathFor: (n: number) => string,
  handle: (fileName: string, tmp: string) => Promise<void>,
): Promise<ZipSummary> {
  const summary: ZipSummary = { mp3Count: 0, skippedOther: 0, errors: [], truncated: undefined };
  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.openPromise(zipPath, {
      lazyEntries: true,
      decodeStrings: false,
      autoClose: false,
      validateEntrySizes: true,
    });
  } catch {
    throw new ZipError('архив повреждён или это не ZIP');
  }
  let total = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      const fullName = decodeZipName(
        entry.fileNameRaw,
        entry.generalPurposeBitFlag,
        entry.extraFields,
      ).replace(/\\/g, '/');
      if (fullName.endsWith('/') || isJunkPath(fullName)) continue;
      const fileName = fullName.split('/').pop() ?? '';
      if (!/\.mp3$/i.test(fileName)) {
        summary.skippedOther++;
        continue;
      }
      summary.mp3Count++;
      if (summary.mp3Count > limits.maxFiles) {
        summary.truncated = `в архиве больше ${limits.maxFiles} MP3 — остальные пропущены`;
        break;
      }
      if (entry.isEncrypted()) {
        summary.errors.push({ name: fileName, reason: 'файл в архиве зашифрован' });
        continue;
      }
      if (!entry.canDecodeFileData()) {
        summary.errors.push({ name: fileName, reason: 'неподдерживаемое сжатие' });
        continue;
      }
      if (entry.uncompressedSize > limits.maxEntryBytes) {
        summary.errors.push({ name: fileName, reason: 'слишком большой файл' });
        continue;
      }
      total += entry.uncompressedSize;
      if (total > limits.maxTotalBytes) {
        summary.truncated = 'архив слишком большой после распаковки — остальные файлы пропущены';
        break;
      }
      const tmp = tmpPathFor(summary.mp3Count);
      try {
        // validateEntrySizes: поток оборвётся, если данных больше, чем заявлено в архиве.
        const stream = await zip.openReadStreamPromise(entry);
        await pipeline(stream, createWriteStream(tmp, { flags: 'wx' }));
      } catch {
        summary.errors.push({ name: fileName, reason: 'не удалось распаковать' });
        continue;
      }
      await handle(fileName, tmp);
    }
  } catch (err) {
    if (err instanceof ZipError) throw err;
    summary.truncated = 'архив повреждён — обработан не целиком';
  } finally {
    zip.close();
  }
  return summary;
}

export class ZipError extends Error {}
