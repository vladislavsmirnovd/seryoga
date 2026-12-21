import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

export const PLAYLIST_LIMITS = { playlists: 200, tracks: 2000, nameLength: 60 } as const;

const playlistSchema = z.object({
  id: z.string(),
  name: z.string(),
  trackIds: z.array(z.string()),
  updatedAt: z.number(),
});

const fileSchema = z.object({ version: z.literal(1), playlists: z.array(playlistSchema) });

export type Playlist = z.infer<typeof playlistSchema>;

export class PlaylistError extends Error {}

export interface PlaylistLogger {
  warn(obj: object, msg: string): void;
}

/**
 * Сохранённые плейлисты (общие для всех серверов, как и библиотека): data/playlists.json.
 * Треки хранятся по ID; трек, файла которого уже нет, пропускается при запуске.
 */
export class PlaylistStore {
  private items: Playlist[] = [];
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    readonly file: string,
    private readonly log: PlaylistLogger,
    private readonly debounceMs = 300,
  ) {}

  static inDir(dataDir: string, log: PlaylistLogger): PlaylistStore {
    return new PlaylistStore(path.join(dataDir, 'playlists.json'), log);
  }

  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.log.warn({ err, file: this.file }, 'Не удалось прочитать playlists.json');
      }
      return;
    }
    try {
      this.items = fileSchema.parse(JSON.parse(raw)).playlists;
    } catch (err) {
      // Повреждённый файл не затираем молча: сохраняем копию рядом.
      this.log.warn(
        { err, file: this.file },
        'playlists.json повреждён — копия сохранена в .broken',
      );
      await writeFile(`${this.file}.broken`, raw).catch(() => {});
      this.items = [];
    }
  }

  /** Плейлисты по алфавиту. */
  list(): readonly Playlist[] {
    return [...this.items].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  get(id: string): Playlist | undefined {
    return this.items.find((p) => p.id === id);
  }

  /** Поиск по имени без учёта регистра: точное совпадение, затем подстрока. */
  find(nameOrId: string): Playlist | undefined {
    const q = nameOrId.trim().toLowerCase();
    return (
      this.get(nameOrId) ??
      this.items.find((p) => p.name.toLowerCase() === q) ??
      this.items.find((p) => p.name.toLowerCase().includes(q))
    );
  }

  create(name: string, trackIds: string[] = []): Playlist {
    if (this.items.length >= PLAYLIST_LIMITS.playlists) {
      throw new PlaylistError(`не больше ${PLAYLIST_LIMITS.playlists} плейлистов`);
    }
    const playlist: Playlist = {
      id: randomBytes(6).toString('hex'),
      name: this.checkName(name),
      trackIds: this.checkTracks(trackIds),
      updatedAt: Date.now(),
    };
    this.items.push(playlist);
    this.schedule();
    return playlist;
  }

  update(id: string, patch: { name?: string; trackIds?: string[] }): Playlist {
    const playlist = this.get(id);
    if (!playlist) throw new PlaylistError('плейлист не найден');
    if (patch.name !== undefined) playlist.name = this.checkName(patch.name, id);
    if (patch.trackIds !== undefined) playlist.trackIds = this.checkTracks(patch.trackIds);
    playlist.updatedAt = Date.now();
    this.schedule();
    return playlist;
  }

  delete(id: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((p) => p.id !== id);
    if (this.items.length === before) return false;
    this.schedule();
    return true;
  }

  /** Трек удалён из библиотеки — убираем его из всех плейлистов. */
  removeTrackIds(ids: ReadonlySet<string>): void {
    let changed = false;
    for (const p of this.items) {
      const kept = p.trackIds.filter((t) => !ids.has(t));
      if (kept.length !== p.trackIds.length) {
        p.trackIds = kept;
        changed = true;
      }
    }
    if (changed) this.schedule();
  }

  /** Файл трека переименован — подставляем новый ID. */
  renameTrackId(oldId: string, newId: string): void {
    let changed = false;
    for (const p of this.items) {
      if (p.trackIds.includes(oldId)) {
        p.trackIds = p.trackIds.map((t) => (t === oldId ? newId : t));
        changed = true;
      }
    }
    if (changed) this.schedule();
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      this.enqueueWrite();
    }
    await this.writing;
  }

  private checkName(name: string, selfId?: string): string {
    const clean = name.replace(/\s+/g, ' ').trim();
    if (!clean) throw new PlaylistError('введите название');
    if (clean.length > PLAYLIST_LIMITS.nameLength) {
      throw new PlaylistError(`название длиннее ${PLAYLIST_LIMITS.nameLength} символов`);
    }
    const lower = clean.toLowerCase();
    if (this.items.some((p) => p.id !== selfId && p.name.toLowerCase() === lower)) {
      throw new PlaylistError('плейлист с таким названием уже есть');
    }
    return clean;
  }

  private checkTracks(ids: string[]): string[] {
    if (ids.length > PLAYLIST_LIMITS.tracks) {
      throw new PlaylistError(`не больше ${PLAYLIST_LIMITS.tracks} треков в плейлисте`);
    }
    if (!ids.every((id) => typeof id === 'string' && /^[0-9a-f]{12}$/.test(id))) {
      throw new PlaylistError('неверный ID трека');
    }
    return [...ids];
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.enqueueWrite();
    }, this.debounceMs);
    this.timer.unref();
  }

  private enqueueWrite(): void {
    const data = JSON.stringify({ version: 1, playlists: this.items }, null, 2);
    this.writing = this.writing.then(() => this.write(data));
  }

  /** Атомарная запись: временный файл + rename. */
  private async write(data: string): Promise<void> {
    try {
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, data, 'utf8');
      await rename(tmp, this.file);
    } catch (err) {
      this.log.warn({ err, file: this.file }, 'Не удалось сохранить playlists.json');
    }
  }
}
