import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { isInside, scanLibrary, type ScanLogger } from './scanner.js';
import type { Track } from './types.js';

export interface RescanResult {
  total: number;
  added: number;
  removed: string[];
  durationMs: number;
}

/** Индекс треков в памяти. Пути наружу не отдаются: всё работает через ID. */
export class Library {
  private tracks: Track[] = [];
  private byId = new Map<string, Track>();
  private scanning: Promise<RescanResult> | null = null;
  private realRoot: string | null = null;

  constructor(
    readonly root: string,
    private readonly log: ScanLogger,
  ) {}

  get size(): number {
    return this.tracks.length;
  }

  get isScanning(): boolean {
    return this.scanning !== null;
  }

  all(): readonly Track[] {
    return this.tracks;
  }

  get(id: string): Track | undefined {
    return this.byId.get(id);
  }

  /** Поиск по подстроке в названии, исполнителе и имени файла без учёта регистра. */
  search(query: string, limit = Infinity): Track[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return this.tracks.slice(0, limit);
    const result: Track[] = [];
    for (const t of this.tracks) {
      if (words.every((w) => t.searchKey.includes(w))) {
        result.push(t);
        if (result.length >= limit) break;
      }
    }
    return result;
  }

  /** Находит трек по ID или, если такого ID нет, по первому совпадению поиска. */
  resolve(idOrQuery: string): Track | undefined {
    return this.get(idOrQuery.trim()) ?? this.search(idOrQuery, 1)[0];
  }

  /** Пересканирует папку. Параллельные вызовы ждут уже идущее сканирование. */
  rescan(): Promise<RescanResult> {
    this.scanning ??= this.doScan().finally(() => {
      this.scanning = null;
    });
    return this.scanning;
  }

  /**
   * Абсолютный путь к файлу трека — только если файл существует и (после разрешения
   * симлинков) лежит внутри MUSIC_DIR. Иначе бросает ошибку.
   */
  async resolvePlayablePath(track: Track): Promise<string> {
    this.realRoot ??= await realpath(this.root);
    const candidate = path.resolve(this.root, track.relPath);
    if (!isInside(path.resolve(this.root), candidate)) {
      throw new Error('Путь трека вне MUSIC_DIR');
    }
    const real = await realpath(candidate); // бросит ENOENT, если файл исчез
    if (!isInside(this.realRoot, real)) {
      throw new Error('Файл трека ведёт за пределы MUSIC_DIR');
    }
    return real;
  }

  private async doScan(): Promise<RescanResult> {
    const started = Date.now();
    const tracks = await scanLibrary(this.root, this.log);
    const oldIds = new Set(this.byId.keys());
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const removed = [...oldIds].filter((id) => !byId.has(id));
    const added = tracks.filter((t) => !oldIds.has(t.id)).length;
    this.tracks = tracks;
    this.byId = byId;
    this.realRoot = await realpath(this.root);
    return { total: tracks.length, added, removed, durationMs: Date.now() - started };
  }
}
