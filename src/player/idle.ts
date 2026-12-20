import type { Logger } from '../logger.js';
import type { GuildPlayer } from './guildPlayer.js';

export type IdleReason = 'empty' | 'stopped';

export interface IdleProbe {
  /** Сколько людей (не ботов) в голосовом канале бота; undefined — бот не в канале. */
  humansInBotChannel(guildId: string): number | undefined;
}

/**
 * Автовыход: если в канале бота не осталось людей или ничего не играет,
 * через timeoutMs бот выходит. Любая активность отменяет таймер.
 */
export class IdleWatcher {
  private readonly timers = new Map<string, { reason: IdleReason; timer: NodeJS.Timeout }>();

  constructor(
    private readonly probe: IdleProbe,
    private readonly timeoutMs: number,
    private readonly log: Pick<Logger, 'info'>,
  ) {}

  attach(player: GuildPlayer): void {
    player.on('change', () => this.check(player));
  }

  /** Причина простоя или null, если бот занят делом. */
  reason(player: GuildPlayer): IdleReason | null {
    if (!player.isConnected) return null;
    const humans = this.probe.humansInBotChannel(player.guildId);
    if (humans === 0) return 'empty';
    if (player.status === 'stopped') return 'stopped';
    return null;
  }

  /** Пересчитывает таймер плеера (вызывать при смене состояния и голосовых событиях). */
  check(player: GuildPlayer): void {
    const reason = this.reason(player);
    const existing = this.timers.get(player.guildId);
    if (!reason) {
      if (existing) this.cancel(player.guildId);
      return;
    }
    if (existing?.reason === reason) return;
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      this.timers.delete(player.guildId);
      const still = this.reason(player);
      if (!still) return;
      this.log.info({ guildId: player.guildId, reason: still }, 'Автовыход по простою');
      player.leave();
    }, this.timeoutMs);
    timer.unref();
    this.timers.set(player.guildId, { reason, timer });
  }

  isPending(guildId: string): boolean {
    return this.timers.has(guildId);
  }

  cancel(guildId: string): void {
    const t = this.timers.get(guildId);
    if (t) clearTimeout(t.timer);
    this.timers.delete(guildId);
  }

  stopAll(): void {
    for (const t of this.timers.values()) clearTimeout(t.timer);
    this.timers.clear();
  }
}
