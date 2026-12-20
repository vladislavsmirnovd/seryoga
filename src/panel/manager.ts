import {
  DiscordAPIError,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  type Client,
  type GuildTextBasedChannel,
} from 'discord.js';
import { trackLabel } from '../format.js';
import type { Library } from '../library/library.js';
import type { Logger } from '../logger.js';
import { sendChannelNotice } from '../notifier.js';
import type { GuildPlayer } from '../player/guildPlayer.js';
import type { PlayerRegistry } from '../player/registry.js';
import type { PanelRef, StateStore } from '../state.js';
import { renderPanel, type PanelRenderOptions } from './render.js';

/** Не чаще одной правки панели за этот интервал (лимиты Discord). */
const EDIT_INTERVAL_MS = 1500;
/** Сколько показывать уведомление в панели. */
const NOTICE_TTL_MS = 60_000;

/** Ошибки, после которых панель считается потерянной (удалена, нет доступа). */
const GONE_CODES = new Set<number | string>([
  RESTJSONErrorCodes.UnknownMessage,
  RESTJSONErrorCodes.UnknownChannel,
  RESTJSONErrorCodes.MissingAccess,
  RESTJSONErrorCodes.MissingPermissions,
]);

interface Notice {
  text: string;
  until: number;
}

/** Одна постоянная панель на сервер: публикует, обновляет по событиям, восстанавливает. */
export class PanelManager {
  private readonly lastEdit = new Map<string, number>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly notices = new Map<string, Notice>();
  private readonly inFlight = new Map<string, Promise<void>>();
  /** После перевода в «офлайн» панели больше не обновляются. */
  private closed = false;

  constructor(
    private readonly client: Client,
    private readonly library: Library,
    private readonly players: PlayerRegistry,
    private readonly state: StateStore,
    private readonly log: Logger,
  ) {}

  /** Подписывается на события плеера. Вызывается при создании плеера. */
  attach(player: GuildPlayer): void {
    player.on('change', () => this.schedule(player.guildId));
    player.on('trackError', (track) => {
      const text = `⚠️ Пропущен трек${track ? ` «${trackLabel(track)}»` : ''}: не удалось воспроизвести.`;
      this.notify(player, text);
    });
    player.on('tooManyErrors', () => {
      this.notify(
        player,
        '⛔ Несколько треков подряд не воспроизводятся — остановился. Проверьте файлы.',
      );
    });
  }

  ref(guildId: string): PanelRef | undefined {
    return this.state.guild(guildId).panel;
  }

  /** Публикует панель в канале; старая панель удаляется. */
  async publish(channel: GuildTextBasedChannel): Promise<void> {
    const guildId = channel.guild.id;
    const old = this.ref(guildId);
    if (old) {
      this.state.update(guildId, { panel: undefined });
      await this.deleteMessage(old);
    }
    const player = this.players.obtain(guildId);
    const msg = await channel.send({
      ...renderPanel(player, this.library, { notice: this.activeNotice(guildId) }),
      allowedMentions: { parse: [] },
    });
    this.state.update(guildId, { panel: { channelId: channel.id, messageId: msg.id } });
    this.lastEdit.set(guildId, Date.now());
    this.log.info({ guildId, channelId: channel.id, messageId: msg.id }, 'Панель опубликована');
  }

  /** Что мешает опубликовать панель в канале (права бота), или null. */
  missingPermissions(channel: GuildTextBasedChannel): string | null {
    const me = channel.guild.members.me;
    if (!me) return 'Бот ещё не готов.';
    const perms = channel.permissionsFor(me);
    const need = [
      [PermissionFlagsBits.ViewChannel, 'Просмотр канала'],
      [PermissionFlagsBits.SendMessages, 'Отправка сообщений'],
      [PermissionFlagsBits.EmbedLinks, 'Встраивание ссылок'],
    ] as const;
    const missing = need.filter(([flag]) => !perms.has(flag)).map(([, name]) => name);
    return missing.length > 0 ? `У бота нет прав в этом канале: ${missing.join(', ')}.` : null;
  }

  /** Планирует обновление: сразу, если давно не правили, иначе — через остаток интервала. */
  schedule(guildId: string): void {
    if (this.closed || !this.ref(guildId) || this.timers.has(guildId)) return;
    const wait = Math.max(0, (this.lastEdit.get(guildId) ?? 0) + EDIT_INTERVAL_MS - Date.now());
    const timer = setTimeout(() => {
      this.timers.delete(guildId);
      void this.update(guildId);
    }, wait);
    timer.unref();
    this.timers.set(guildId, timer);
  }

  /** После перезапуска: обновляет сохранённые панели; удалённые забывает. */
  async restoreAll(): Promise<void> {
    for (const guildId of this.state.guildIds()) {
      if (!this.ref(guildId)) continue;
      if (!this.client.guilds.cache.has(guildId)) {
        this.state.update(guildId, { panel: undefined });
        continue;
      }
      this.players.obtain(guildId);
      await this.update(guildId);
    }
  }

  /** При остановке: панели переводятся в «офлайн». */
  async shutdownAll(timeoutMs = 3000): Promise<void> {
    this.closed = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    const jobs = this.state
      .guildIds()
      .filter((id) => this.ref(id))
      .map((id) => this.update(id, { offline: true }));
    await Promise.race([
      Promise.allSettled(jobs),
      new Promise((r) => setTimeout(r, timeoutMs).unref()),
    ]);
  }

  private async update(guildId: string, options: PanelRenderOptions = {}): Promise<void> {
    // Правки одной панели идут по очереди, чтобы старое состояние не перезаписало новое.
    const prev = this.inFlight.get(guildId) ?? Promise.resolve();
    const job = prev.then(() => this.doUpdate(guildId, options));
    this.inFlight.set(guildId, job);
    await job;
    if (this.inFlight.get(guildId) === job) this.inFlight.delete(guildId);
  }

  private async doUpdate(guildId: string, options: PanelRenderOptions): Promise<void> {
    const ref = this.ref(guildId);
    if (!ref) return;
    this.lastEdit.set(guildId, Date.now());
    const player = this.players.get(guildId);
    try {
      const channel = await this.client.channels.fetch(ref.channelId);
      if (!channel?.isTextBased() || channel.isDMBased())
        throw new Error('Канал панели недоступен');
      await channel.messages.edit(
        ref.messageId,
        renderPanel(player, this.library, { notice: this.activeNotice(guildId), ...options }),
      );
    } catch (err) {
      if (err instanceof DiscordAPIError && GONE_CODES.has(err.code)) {
        this.log.warn({ guildId, code: err.code }, 'Панель удалена или недоступна — жду /panel');
        this.state.update(guildId, { panel: undefined });
      } else {
        this.log.warn({ err, guildId }, 'Не удалось обновить панель');
      }
    }
  }

  private notify(player: GuildPlayer, text: string): void {
    if (!this.ref(player.guildId)) {
      void sendChannelNotice(this.client, player, text, this.log);
      return;
    }
    this.notices.set(player.guildId, { text, until: Date.now() + NOTICE_TTL_MS });
    this.schedule(player.guildId);
    // Убираем уведомление из панели, когда оно устареет.
    setTimeout(() => this.schedule(player.guildId), NOTICE_TTL_MS + 100).unref();
  }

  private activeNotice(guildId: string): string | undefined {
    const n = this.notices.get(guildId);
    if (!n) return undefined;
    if (n.until < Date.now()) {
      this.notices.delete(guildId);
      return undefined;
    }
    return n.text;
  }

  private async deleteMessage(ref: PanelRef): Promise<void> {
    try {
      const channel = await this.client.channels.fetch(ref.channelId);
      if (channel?.isTextBased() && !channel.isDMBased())
        await channel.messages.delete(ref.messageId);
    } catch {
      // Уже удалено или нет доступа — не важно.
    }
  }
}
