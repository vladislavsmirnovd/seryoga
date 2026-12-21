import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  type AudioPlayer,
  type AudioResource,
  type VoiceConnection,
} from '@discordjs/voice';
import type { VoiceBasedChannel } from 'discord.js';
import type { Library } from '../library/library.js';
import type { Track } from '../library/types.js';
import type { Logger } from '../logger.js';
import type { OpusCache } from './opusCache.js';
import { Queue, type RepeatMode } from './queue.js';

/** После стольких ошибок подряд плеер останавливается, чтобы не крутиться в цикле. */
const MAX_CONSECUTIVE_ERRORS = 3;
/**
 * FFmpeg кодирует в ровном темпе (в 1,5 раза быстрее реального времени, с запасом 0,5 с
 * на старте), а не рывками на полной скорости: на VPS с лимитом CPU рывок съедает квоту,
 * весь процесс замораживается, и звук заикается.
 */
const FFMPEG_READ_RATE = '1.5';
const FFMPEG_INITIAL_BURST_SEC = '0.5';
/** Сложность кодера Opus: 5 вместо 10 — на 25–30% меньше CPU, на 128 кбит/с разницы не слышно. */
const OPUS_COMPLEXITY = '5';

export type PlayerStatus = 'playing' | 'paused' | 'stopped';

export interface GuildPlayerEvents {
  /** Любое изменение, которое стоит показать пользователю (трек, пауза, очередь, режим). */
  change: [];
  /** Трек не удалось воспроизвести. */
  trackError: [track: Track | undefined, reason: string];
  /** Плеер остановлен после нескольких ошибок подряд. */
  tooManyErrors: [];
  /** Голосовое подключение уничтожено (выход, обрыв). */
  disconnected: [];
  /** Изменён режим повтора (для сохранения в state.json). */
  repeat: [mode: RepeatMode];
}

/** Откуда идёт звук текущего трека: FFmpeg или готовый файл из кэша. */
export type AudioSource = 'ffmpeg' | 'cache';

interface ResourceMeta {
  token: number;
  trackId: string;
  source: AudioSource;
  exit: Promise<number | null>;
  stderr: string[];
}

/** Плеер одного сервера: голосовое подключение, AudioPlayer, FFmpeg и очередь. */
export class GuildPlayer extends EventEmitter<GuildPlayerEvents> {
  readonly queue = new Queue();
  private connection: VoiceConnection | null = null;
  private readonly audio: AudioPlayer;
  private resource: AudioResource<ResourceMeta> | null = null;
  /** Единственный FFmpeg-процесс этого плеера. */
  private proc: ChildProcessByStdio<null, Readable, Readable> | null = null;
  /** Поток из файла кэша, если трек играет из кэша. */
  private cacheStream: Readable | null = null;
  /** Растёт при каждом запуске/остановке: события от старых ресурсов игнорируются. */
  private token = 0;
  private consecutiveErrors = 0;
  private destroyed = false;
  /** Кто последним управлял плеером (для панели). */
  lastActor: string | undefined;
  /** Текстовый канал для коротких уведомлений (последний, откуда звали бота). */
  textChannelId: string | undefined;

  constructor(
    readonly guildId: string,
    private readonly library: Library,
    private readonly log: Logger,
    private readonly cache?: OpusCache,
    private readonly bitrateKbps = 128,
  ) {
    super();
    this.audio = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    this.audio.on(AudioPlayerStatus.Idle, (oldState) => {
      if (oldState.status === AudioPlayerStatus.Idle) return;
      const meta = (oldState.resource as AudioResource<ResourceMeta>).metadata;
      if (meta.token !== this.token) return; // ресурс заменён или остановлен вручную
      void this.handleTrackFinished(meta);
    });
    this.audio.on('error', (err) => {
      const meta = (err.resource as AudioResource<ResourceMeta>).metadata;
      this.log.warn(
        { err, guildId, trackId: meta.trackId, stderr: meta.stderr.join('') },
        'Ошибка воспроизведения',
      );
    });
  }

  // --- Состояние ---

  get channelId(): string | undefined {
    return this.connection?.joinConfig.channelId ?? undefined;
  }

  get isConnected(): boolean {
    return (
      this.connection !== null &&
      this.connection.state.status !== VoiceConnectionStatus.Destroyed &&
      this.connection.state.status !== VoiceConnectionStatus.Disconnected
    );
  }

  get status(): PlayerStatus {
    const s = this.audio.state.status;
    if (s === AudioPlayerStatus.Paused || s === AudioPlayerStatus.AutoPaused) {
      return this.resource ? 'paused' : 'stopped';
    }
    if (s === AudioPlayerStatus.Idle || !this.queue.isActive) return 'stopped';
    return 'playing';
  }

  /** Пауза, поставленная пользователем (не авто-пауза из-за отсутствия слушателей). */
  get isPausedByUser(): boolean {
    return this.audio.state.status === AudioPlayerStatus.Paused;
  }

  get currentTrack(): Track | undefined {
    const id = this.queue.currentId;
    return id ? this.library.get(id) : undefined;
  }

  /** Откуда идёт звук текущего трека (для диагностики). */
  get audioSource(): AudioSource | undefined {
    return this.resource?.metadata.source;
  }

  get elapsedMs(): number {
    return this.resource?.playbackDuration ?? 0;
  }

  get repeat(): RepeatMode {
    return this.queue.repeat;
  }

  // --- Подключение ---

  async connect(channel: VoiceBasedChannel): Promise<void> {
    if (this.connection && this.channelId === channel.id && this.isConnected) return;
    if (this.connection && this.isConnected) {
      // Переезд в другой канал: тот же объект подключения.
      this.connection.rejoin({ channelId: channel.id, selfDeaf: true, selfMute: false });
      await entersState(this.connection, VoiceConnectionStatus.Ready, 15_000);
      this.log.info({ guildId: this.guildId, channelId: channel.id }, 'Переход в другой канал');
      return;
    }
    const connection = joinVoiceChannel({
      guildId: channel.guild.id,
      channelId: channel.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: true,
    });
    this.connection = connection;
    connection.on('stateChange', (oldState, newState) => {
      this.log.debug(
        { guildId: this.guildId, from: oldState.status, to: newState.status },
        'Голос: смена состояния',
      );
    });
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      void (async () => {
        try {
          await Promise.race([
            entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
            entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
          ]);
          // Переподключается (например, бота перетащили в другой канал).
        } catch {
          this.log.warn({ guildId: this.guildId }, 'Голос: соединение потеряно, сброс');
          if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
        }
      })();
    });
    connection.on(VoiceConnectionStatus.Destroyed, () => {
      if (this.connection !== connection) return;
      this.connection = null;
      this.stopPlayback();
      this.queue.clear();
      this.emit('disconnected');
      this.emit('change');
    });
    connection.on('error', (err) => this.log.warn({ err, guildId: this.guildId }, 'Голос: ошибка'));
    connection.subscribe(this.audio);
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    } catch (err) {
      connection.destroy();
      throw new Error('Не удалось подключиться к голосовому каналу', { cause: err });
    }
    this.log.info(
      { guildId: this.guildId, channelId: channel.id },
      'Подключён к голосовому каналу',
    );
  }

  /** Останавливает воспроизведение, очищает очередь и выходит из канала. */
  leave(): void {
    this.stopPlayback();
    this.queue.clear();
    const conn = this.connection;
    this.connection = null;
    if (conn && conn.state.status !== VoiceConnectionStatus.Destroyed) {
      conn.destroy();
      this.log.info({ guildId: this.guildId }, 'Вышел из голосового канала');
    }
    this.emit('change');
  }

  destroy(): void {
    if (this.destroyed) return;
    this.leave();
    this.destroyed = true;
    this.audio.stop(true);
    this.removeAllListeners();
  }

  // --- Управление ---

  /** Добавляет треки в конец; если ничего не играет — запускает первый из добавленных. */
  async enqueue(ids: string[]): Promise<{ started: boolean }> {
    if (ids.length === 0) return { started: false };
    const first = this.queue.add(ids);
    if (!this.queue.isActive) {
      this.queue.jumpTo(first);
      await this.startCurrent();
      return { started: true };
    }
    this.emit('change');
    return { started: false };
  }

  /** Ставит трек следующим; если ничего не играет — запускает его. */
  async enqueueNext(id: string): Promise<{ started: boolean }> {
    const index = this.queue.insertNext(id);
    if (!this.queue.isActive) {
      this.queue.jumpTo(index);
      await this.startCurrent();
      return { started: true };
    }
    this.emit('change');
    return { started: false };
  }

  /** Заменяет очередь и начинает с первого трека. */
  async playList(ids: string[]): Promise<void> {
    this.queue.replace(ids);
    await this.startCurrent();
  }

  /** «Играть сейчас» для трека из библиотеки: ставит его следующим и сразу включает. */
  async playNow(id: string): Promise<void> {
    const index = this.queue.insertNext(id);
    this.queue.jumpTo(index);
    await this.startCurrent();
  }

  /** Включает первый трек сразу, остальные ставит за ним в том же порядке. */
  async playNowMany(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const index = this.queue.insertNext(ids[0]!);
    this.queue.jumpTo(index);
    for (const id of ids.slice(1).reverse()) this.queue.insertNext(id);
    await this.startCurrent();
  }

  /** «Играть следующим» для трека, уже стоящего в очереди (индекс с нуля). */
  moveToNext(index: number): number {
    const to = this.queue.moveToNext(index);
    if (to >= 0) this.emit('change');
    return to;
  }

  /** Делает трек с индексом текущим и запускает. */
  async playIndex(index: number): Promise<boolean> {
    if (!this.queue.jumpTo(index)) return false;
    await this.startCurrent();
    return true;
  }

  /** Пауза. Если трек ещё буферизуется — дожидается начала воспроизведения. */
  async pause(): Promise<boolean> {
    if (this.audio.state.status === AudioPlayerStatus.Buffering) {
      try {
        await entersState(this.audio, AudioPlayerStatus.Playing, 3_000);
      } catch {
        return false;
      }
    }
    const ok = this.audio.pause(true);
    if (ok) this.emit('change');
    return ok;
  }

  resume(): boolean {
    const ok = this.audio.unpause();
    if (ok) this.emit('change');
    return ok;
  }

  /** «Следующий» вручную. Возвращает false, если очередь закончилась. */
  async skip(): Promise<boolean> {
    const next = this.queue.next();
    if (next < 0) {
      this.stopPlayback();
      this.emit('change');
      return false;
    }
    await this.startCurrent();
    return true;
  }

  async previous(): Promise<boolean> {
    const r = this.queue.previous(this.elapsedMs);
    if (r.action === 'none') return false;
    await this.startCurrent();
    return true;
  }

  /** «Стоп»: очередь очищается, бот остаётся в канале. */
  stop(): void {
    this.stopPlayback();
    this.queue.clear();
    this.emit('change');
  }

  setRepeat(mode: RepeatMode): void {
    if (this.queue.repeat === mode) return;
    this.queue.repeat = mode;
    this.emit('repeat', mode);
    this.emit('change');
  }

  /** Перемешивает треки после текущего. */
  shuffle(): void {
    this.queue.shuffle();
    this.emit('change');
  }

  /** Переставляет трек (индексы с нуля). Текущий трек продолжает играть. */
  move(from: number, to: number): boolean {
    const ok = this.queue.move(from, to);
    if (ok) this.emit('change');
    return ok;
  }

  /** Удаляет трек (индекс с нуля). Удаление текущего = переход к следующему. */
  async remove(index: number): Promise<boolean> {
    const { removed, currentRemoved } = this.queue.remove(index);
    if (!removed) return false;
    if (currentRemoved) {
      if (this.queue.isActive) await this.startCurrent();
      else this.stopPlayback();
    }
    this.emit('change');
    return true;
  }

  /** Очищает очередь, кроме текущего трека. */
  clearUpcoming(): void {
    this.queue.clearExceptCurrent();
    this.emit('change');
  }

  /** Файл трека переименован через веб-панель: очередь и текущий трек сохраняются. */
  onTrackRenamed(oldId: string, newId: string): void {
    this.queue.renameId(oldId, newId);
    this.emit('change');
  }

  /** Вызывается после пересканирования: убирает исчезнувшие треки. */
  async onTracksRemoved(ids: ReadonlySet<string>): Promise<void> {
    const { currentRemoved } = this.queue.removeIds(ids);
    if (currentRemoved) {
      if (this.queue.isActive) await this.startCurrent();
      else this.stopPlayback();
    }
    this.emit('change');
  }

  // --- Воспроизведение ---

  /** Запускает текущий трек очереди. Ошибки обрабатываются по правилу пропуска. */
  private async startCurrent(userAction = true): Promise<void> {
    if (userAction) this.consecutiveErrors = 0;
    // Цикл вместо рекурсии: пропускаем подряд идущие нечитаемые треки.
    for (;;) {
      const id = this.queue.currentId;
      if (id === undefined) {
        this.stopPlayback();
        this.emit('change');
        return;
      }
      const token = ++this.token;
      const track = this.library.get(id);
      try {
        if (!track) throw new Error('Трек не найден в библиотеке');
        const file = await this.library.resolvePlayablePath(track);
        const cached = await this.cache?.lookup(file);
        if (token !== this.token) return; // пока искали файл, пришла другая команда
        if (cached?.hit) this.playCached(cached.hit, track.id, token);
        else this.play(file, track.id, token, cached?.key);
        this.log.info(
          { guildId: this.guildId, trackId: id, title: track.title, cached: !!cached?.hit },
          'Играет трек',
        );
        this.emit('change');
        return;
      } catch (err) {
        if (token !== this.token) return;
        const reason = err instanceof Error ? err.message : String(err);
        if (!this.registerError(track, id, reason)) return;
        if (this.queue.next() < 0) {
          this.stopPlayback();
          this.emit('change');
          return;
        }
      }
    }
  }

  /** Трек уже закодирован: читаем Ogg/Opus с диска, FFmpeg не нужен. */
  private playCached(cached: string, trackId: string, token: number): void {
    this.killCurrentProcess();
    const stderr: string[] = [];
    const stream = createReadStream(cached);
    let failed = false;
    stream.once('error', (err) => {
      failed = true;
      stderr.push(String(err));
    });
    const exit = new Promise<number | null>((resolve) =>
      stream.once('close', () => resolve(failed ? -1 : 0)),
    );
    const resource = createAudioResource<ResourceMeta>(stream, {
      inputType: StreamType.OggOpus,
      metadata: { token, trackId, source: 'cache', exit, stderr },
    });
    this.resource = resource;
    this.cacheStream = stream;
    this.audio.play(resource);
  }

  private play(file: string, trackId: string, token: number, cacheKey?: string): void {
    this.killCurrentProcess();
    const proc = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-threads',
        '1',
        '-readrate',
        FFMPEG_READ_RATE,
        '-readrate_initial_burst',
        FFMPEG_INITIAL_BURST_SEC,
        '-i',
        file,
        '-map',
        '0:a:0',
        '-vn',
        '-c:a',
        'libopus',
        '-b:a',
        `${this.bitrateKbps}k`,
        '-compression_level',
        OPUS_COMPLEXITY,
        '-ar',
        '48000',
        '-ac',
        '2',
        '-f',
        'ogg',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const stderr: string[] = [];
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk: string) => {
      if (stderr.join('').length < 2000) stderr.push(chunk);
    });
    proc.stdout.on('error', () => {}); // EPIPE при остановке — не ошибка
    const exit = new Promise<number | null>((resolve) => {
      proc.once('close', (code) => resolve(code));
      proc.once('error', (err) => {
        stderr.push(String(err));
        resolve(-1);
      });
    });
    const resource = createAudioResource<ResourceMeta>(proc.stdout, {
      inputType: StreamType.OggOpus,
      metadata: { token, trackId, source: 'ffmpeg', exit, stderr },
    });
    // Звук, который всё равно кодируется, заодно сохраняем: в следующий раз — без FFmpeg.
    if (cacheKey && this.cache) this.cache.record(cacheKey, proc.stdout, exit);
    this.resource = resource;
    this.proc = proc;
    this.audio.play(resource);
  }

  private async handleTrackFinished(meta: ResourceMeta): Promise<void> {
    // Дожидаемся завершения FFmpeg, чтобы отличить конец трека от ошибки чтения.
    const code = await Promise.race([
      meta.exit,
      new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 2000)),
    ]);
    if (meta.token !== this.token) return;
    if (code !== 0 && code !== 'timeout') {
      const track = this.library.get(meta.trackId);
      const reason = meta.stderr.join('').trim().split('\n').pop() || `ffmpeg: код ${code}`;
      if (!this.registerError(track, meta.trackId, reason)) return;
      // Битый трек не повторяем даже при repeat=track.
      if (this.queue.next() < 0) {
        this.stopPlayback();
        this.emit('change');
        return;
      }
      await this.startCurrent(false);
      return;
    }
    this.consecutiveErrors = 0;
    const next = this.queue.onTrackEnd();
    if (next < 0) {
      this.resource = null;
      this.log.info({ guildId: this.guildId }, 'Очередь закончилась');
      this.emit('change');
      return;
    }
    await this.startCurrent(false);
  }

  /** Учитывает ошибку трека. Возвращает false, если плеер остановлен из-за серии ошибок. */
  private registerError(track: Track | undefined, trackId: string, reason: string): boolean {
    this.consecutiveErrors += 1;
    this.log.error(
      { guildId: this.guildId, trackId, reason, consecutive: this.consecutiveErrors },
      'Трек пропущен: не удалось воспроизвести',
    );
    this.emit('trackError', track, reason);
    if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      this.consecutiveErrors = 0;
      this.stopPlayback();
      this.queue.current = -1;
      this.log.error({ guildId: this.guildId }, 'Остановка: несколько ошибок подряд');
      this.emit('tooManyErrors');
      this.emit('change');
      return false;
    }
    return true;
  }

  private stopPlayback(): void {
    this.token++;
    this.resource = null;
    this.audio.stop(true);
    this.killCurrentProcess();
  }

  private killCurrentProcess(): void {
    if (this.proc && this.proc.exitCode === null && this.proc.signalCode === null) {
      this.proc.kill('SIGKILL');
    }
    this.proc = null;
    this.cacheStream?.destroy();
    this.cacheStream = null;
  }
}
