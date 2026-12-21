import { link, readdir, realpath, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { sanitizeFileName, UPLOAD_SUBDIR, UploadError } from '../upload/uploader.js';
import type { Library } from './library.js';
import { isInside } from './scanner.js';
import type { Track } from './types.js';

export interface UploadsListener {
  /** Треки удалены: убрать их из очередей и плейлистов. */
  removed(ids: ReadonlySet<string>): void | Promise<void>;
  /** Файл переименован, у трека новый ID. */
  renamed(oldId: string, newId: string): void;
}

/** Удаление и переименование треков — только внутри MUSIC_DIR/uploads. */
export class UploadsManager {
  private readonly uploadsDir: string;

  constructor(
    private readonly library: Library,
    private readonly listener: UploadsListener,
  ) {
    this.uploadsDir = path.join(library.root, UPLOAD_SUBDIR);
  }

  /** Можно ли менять трек через веб-панель. */
  static isEditable(track: Track): boolean {
    return track.relPath.startsWith(`${UPLOAD_SUBDIR}/`);
  }

  async delete(track: Track): Promise<void> {
    const file = await this.realFile(track);
    await unlink(file);
    // Пустые папки альбомов не оставляем (саму uploads — оставляем).
    await this.removeEmptyDirs(path.dirname(file));
    const ids = new Set([track.id]);
    this.library.removeIds(ids);
    await this.listener.removed(ids);
  }

  /** Переименовывает файл в той же папке. Возвращает трек с новым ID. */
  async rename(track: Track, newName: string): Promise<Track> {
    const file = await this.realFile(track);
    const fileName = sanitizeFileName(newName.trim().replace(/\.mp3$/i, '') + '.mp3');
    const target = path.join(path.dirname(file), fileName);
    if (target === file) return track;
    try {
      await link(file, target); // не перезаписывает существующий файл
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new UploadError('файл с таким именем уже есть');
      }
      throw err;
    }
    await unlink(file);
    const relPath = path.posix.join(path.posix.dirname(track.relPath), fileName);
    this.library.removeIds(new Set([track.id]));
    await this.library.addFiles([relPath]);
    const renamed = this.library.all().find((t) => t.relPath === relPath);
    if (!renamed) throw new UploadError('файл переименован, но не попал в библиотеку');
    this.listener.renamed(track.id, renamed.id);
    return renamed;
  }

  /** Настоящий путь файла трека; ошибка, если он не внутри uploads. */
  private async realFile(track: Track): Promise<string> {
    if (!UploadsManager.isEditable(track)) {
      throw new UploadError('менять можно только загруженные треки (папка uploads)');
    }
    const root = await realpath(this.uploadsDir);
    let file: string;
    try {
      file = await realpath(path.resolve(this.library.root, track.relPath));
    } catch {
      throw new UploadError('файл не найден — обновите список');
    }
    if (!isInside(root, file) || file === root) {
      throw new UploadError('менять можно только загруженные треки (папка uploads)');
    }
    return file;
  }

  private async removeEmptyDirs(dir: string): Promise<void> {
    const root = await realpath(this.uploadsDir);
    let current = dir;
    while (isInside(root, current) && current !== root) {
      if ((await readdir(current)).length > 0) return;
      await rmdir(current);
      current = path.dirname(current);
    }
  }
}
