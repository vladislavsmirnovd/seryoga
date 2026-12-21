/**
 * Чистая логика очереди: без Discord, файловой системы и таймеров.
 * Индексы — с нуля; пользовательские позиции (с единицы) переводит вызывающий код.
 */

export type TrackId = string;
export type RepeatMode = 'off' | 'track' | 'queue';

export const REPEAT_MODES: readonly RepeatMode[] = ['off', 'track', 'queue'];

/** Сколько миллисекунд трека должно пройти, чтобы «Предыдущий» перезапускал текущий. */
export const PREVIOUS_RESTART_THRESHOLD_MS = 5000;

export interface QueueState {
  tracks: TrackId[];
  /** Индекс текущего трека; −1 — ничего не играет. */
  current: number;
  repeat: RepeatMode;
}

export type PreviousResult =
  { action: 'restart'; index: number } | { action: 'play'; index: number } | { action: 'none' };

export class Queue {
  tracks: TrackId[] = [];
  current = -1;
  repeat: RepeatMode = 'off';

  constructor(init?: Partial<QueueState>) {
    if (init?.tracks) this.tracks = [...init.tracks];
    if (init?.current !== undefined) this.current = init.current;
    if (init?.repeat) this.repeat = init.repeat;
  }

  get length(): number {
    return this.tracks.length;
  }

  get currentId(): TrackId | undefined {
    return this.current >= 0 ? this.tracks[this.current] : undefined;
  }

  get isActive(): boolean {
    return this.current >= 0;
  }

  /** Треки после текущего (при −1 — вся очередь). */
  upcoming(limit = Infinity): TrackId[] {
    return this.tracks.slice(this.current + 1, this.current + 1 + limit);
  }

  snapshot(): QueueState {
    return { tracks: [...this.tracks], current: this.current, repeat: this.repeat };
  }

  /** Добавляет треки в конец. Возвращает индекс первого добавленного. */
  add(ids: readonly TrackId[]): number {
    const first = this.tracks.length;
    this.tracks.push(...ids);
    return first;
  }

  /** Ставит трек сразу после текущего (если ничего не играет — в конец). Возвращает его индекс. */
  insertNext(id: TrackId): number {
    if (this.current < 0) return this.add([id]);
    const index = this.current + 1;
    this.tracks.splice(index, 0, id);
    return index;
  }

  /** Делает трек с индексом текущим. Возвращает false для несуществующего индекса. */
  jumpTo(index: number): boolean {
    if (!this.isValid(index)) return false;
    this.current = index;
    return true;
  }

  /** Правило 1: трек доиграл сам. Возвращает индекс следующего трека или −1 (остановка). */
  onTrackEnd(): number {
    if (this.current < 0) return -1;
    if (this.repeat === 'track') return this.current;
    return this.advance();
  }

  /** Правило 2: «Следующий» вручную — всегда вперёд, даже при повторе трека. */
  next(): number {
    if (this.current < 0) return -1;
    return this.advance();
  }

  /** Правило 3: «Предыдущий». */
  previous(elapsedMs: number): PreviousResult {
    if (this.tracks.length === 0) return { action: 'none' };
    if (this.current < 0) {
      // Очередь закончилась: «Предыдущий» возвращает последний трек.
      this.current = this.tracks.length - 1;
      return { action: 'play', index: this.current };
    }
    if (elapsedMs > PREVIOUS_RESTART_THRESHOLD_MS)
      return { action: 'restart', index: this.current };
    if (this.current > 0) {
      this.current -= 1;
      return { action: 'play', index: this.current };
    }
    if (this.repeat === 'queue' && this.tracks.length > 1) {
      this.current = this.tracks.length - 1;
      return { action: 'play', index: this.current };
    }
    return { action: 'restart', index: this.current };
  }

  /** Правило 4: Фишер — Йетс по трекам после текущего. */
  shuffle(random: () => number = Math.random): void {
    const start = this.current + 1;
    for (let i = this.tracks.length - 1; i > start; i--) {
      const j = start + Math.floor(random() * (i - start + 1));
      [this.tracks[i], this.tracks[j]] = [this.tracks[j]!, this.tracks[i]!];
    }
  }

  /** Правило 5: перестановка с корректным сдвигом текущего. */
  move(from: number, to: number): boolean {
    if (!this.isValid(from) || !this.isValid(to)) return false;
    if (from === to) return true;
    const [id] = this.tracks.splice(from, 1);
    this.tracks.splice(to, 0, id!);
    if (this.current === from) this.current = to;
    else if (from < this.current && to >= this.current) this.current -= 1;
    else if (from > this.current && to <= this.current) this.current += 1;
    return true;
  }

  /**
   * «Играть следующим» для трека, уже стоящего в очереди: переносит его сразу за текущий.
   * Возвращает новый индекс трека или −1, если перенос невозможен.
   */
  moveToNext(index: number): number {
    if (!this.isValid(index) || this.current < 0 || index === this.current) return -1;
    const to = index < this.current ? this.current : this.current + 1;
    this.move(index, to);
    return to;
  }

  /**
   * Правило 5: удаление. Если удалён текущий трек, текущим становится следующий
   * (в конце списка — по правилу конца). Возвращает, был ли удалён текущий.
   */
  remove(index: number): { removed: boolean; currentRemoved: boolean } {
    if (!this.isValid(index)) return { removed: false, currentRemoved: false };
    this.tracks.splice(index, 1);
    if (index < this.current) {
      this.current -= 1;
      return { removed: true, currentRemoved: false };
    }
    if (index > this.current) return { removed: true, currentRemoved: false };
    // Удалён текущий: на его индексе теперь следующий трек.
    if (this.current >= this.tracks.length) {
      this.current = this.repeat === 'queue' && this.tracks.length > 0 ? 0 : -1;
    }
    return { removed: true, currentRemoved: true };
  }

  /** Очищает очередь, оставляя только текущий трек. */
  clearExceptCurrent(): void {
    const id = this.currentId;
    this.tracks = id === undefined ? [] : [id];
    this.current = id === undefined ? -1 : 0;
  }

  /** Правило 6: «Стоп» и выход — очередь пуста. */
  clear(): void {
    this.tracks = [];
    this.current = -1;
  }

  /** Заменяет очередь новым списком и делает текущим первый трек. */
  replace(ids: readonly TrackId[]): void {
    this.tracks = [...ids];
    this.current = ids.length > 0 ? 0 : -1;
  }

  /** Удаляет все вхождения указанных треков (например, после пересканирования). */
  /** Файл трека переименован: старый ID заменяется новым везде в очереди, позиции не меняются. */
  renameId(oldId: TrackId, newId: TrackId): void {
    this.tracks = this.tracks.map((id) => (id === oldId ? newId : id));
  }

  removeIds(ids: ReadonlySet<TrackId>): { currentRemoved: boolean } {
    let currentRemoved = false;
    for (let i = this.tracks.length - 1; i >= 0; i--) {
      if (ids.has(this.tracks[i]!)) {
        const r = this.remove(i);
        if (r.currentRemoved) currentRemoved = true;
      }
    }
    return { currentRemoved };
  }

  private advance(): number {
    if (this.current + 1 < this.tracks.length) {
      this.current += 1;
    } else if (this.repeat === 'queue' && this.tracks.length > 0) {
      this.current = 0;
    } else {
      this.current = -1;
    }
    return this.current;
  }

  private isValid(index: number): boolean {
    return Number.isInteger(index) && index >= 0 && index < this.tracks.length;
  }
}
