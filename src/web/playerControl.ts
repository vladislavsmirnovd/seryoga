import type { Library } from '../library/library.js';
import { REPEAT_MODES } from '../player/queue.js';
import type { PlayerRegistry } from '../player/registry.js';
import type { PlayerStatus } from '../player/guildPlayer.js';
import { trackDto, type TrackDto } from './dto.js';

export type PlayerAction = 'toggle' | 'skip' | 'previous' | 'stop' | 'shuffle' | 'repeat';
export type EnqueueMode = 'add' | 'next' | 'now' | 'replace';

export interface PlayerView {
  status: PlayerStatus;
  repeat: string;
  current: TrackDto | null;
  elapsedSec: number;
  /** Позиция текущего трека в очереди (с единицы), 0 — ничего не играет. */
  position: number;
  queueLength: number;
  upcoming: TrackDto[];
}

/** Управление плеером сервера панели из браузера. */
export interface PlayerControl {
  /** null — бот не в голосовом канале. */
  state(): PlayerView | null;
  act(action: PlayerAction, actor: string): Promise<void>;
  /** Возвращает сообщение для пользователя. */
  enqueue(ids: string[], mode: EnqueueMode, actor: string): Promise<string>;
}

export class PlayerControlError extends Error {}

const NOT_CONNECTED =
  'Бот не в голосовом канале. Позовите его в Discord: зайдите в канал и напишите /join.';

export class GuildPlayerControl implements PlayerControl {
  constructor(
    private readonly players: PlayerRegistry,
    private readonly library: Library,
    private readonly guildId: string,
  ) {}

  private connected() {
    const player = this.players.get(this.guildId);
    return player?.isConnected ? player : undefined;
  }

  state(): PlayerView | null {
    const player = this.connected();
    if (!player) return null;
    const q = player.queue;
    const dto = (id: string) => {
      const t = this.library.get(id);
      return t ? trackDto(t) : null;
    };
    return {
      status: player.status,
      repeat: player.repeat,
      current: player.currentTrack ? trackDto(player.currentTrack) : null,
      elapsedSec: Math.floor(player.elapsedMs / 1000),
      position: q.current + 1,
      queueLength: q.length,
      upcoming: q
        .upcoming(30)
        .map(dto)
        .filter((t): t is TrackDto => t !== null),
    };
  }

  async act(action: PlayerAction, actor: string): Promise<void> {
    const player = this.connected();
    if (!player) throw new PlayerControlError(NOT_CONNECTED);
    player.lastActor = actor;
    switch (action) {
      case 'toggle':
        if (player.status === 'playing') await player.pause();
        else if (player.status === 'paused') player.resume();
        else if (player.queue.length > 0) await player.playIndex(Math.max(0, player.queue.current));
        return;
      case 'skip':
        await player.skip();
        return;
      case 'previous':
        await player.previous();
        return;
      case 'stop':
        player.stop();
        return;
      case 'shuffle':
        player.shuffle();
        return;
      case 'repeat': {
        const next = REPEAT_MODES[(REPEAT_MODES.indexOf(player.repeat) + 1) % REPEAT_MODES.length]!;
        player.setRepeat(next);
        return;
      }
    }
  }

  async enqueue(ids: string[], mode: EnqueueMode, actor: string): Promise<string> {
    const player = this.connected();
    if (!player) throw new PlayerControlError(NOT_CONNECTED);
    const valid = ids.filter((id) => this.library.get(id));
    const skipped = ids.length - valid.length;
    if (valid.length === 0) throw new PlayerControlError('Нет доступных треков.');
    player.lastActor = actor;
    const tail = skipped > 0 ? ` Пропущено (файла нет): ${skipped}.` : '';
    switch (mode) {
      case 'add': {
        const { started } = await player.enqueue(valid);
        return `${started ? 'Играет' : 'Добавлено в очередь'}: ${valid.length}.${tail}`;
      }
      case 'next':
        if (!player.queue.isActive) {
          await player.enqueue(valid);
          return `Играет: ${valid.length}.${tail}`;
        }
        // Несколько треков ставим следующими в том же порядке.
        for (const id of [...valid].reverse()) await player.enqueueNext(id);
        return `Будет следующим: ${valid.length}.${tail}`;
      case 'now':
        await player.playNowMany(valid);
        return `Играет сейчас.${tail}`;
      case 'replace':
        await player.playList(valid);
        return `Очередь заменена: ${valid.length}.${tail}`;
    }
  }
}
