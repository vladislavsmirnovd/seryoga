import {
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type APIEmbed,
  type EmbedBuilder,
  type GuildMember,
} from 'discord.js';
import type { BotContext } from '../context.js';
import { trackLabel, truncate } from '../format.js';
import type { GuildPlayer } from '../player/guildPlayer.js';
import { controlDenial, joinTarget } from '../permissions.js';

/** Заготовка слэш-команды: только на серверах, с русским описанием. */
export function command(name: string, description: string): SlashCommandBuilder {
  return new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .setContexts(InteractionContextType.Guild);
}

type Interaction = ChatInputCommandInteraction<'cached'>;

/** Эфемерный ответ, учитывающий deferReply. */
export interface SimpleReply {
  content?: string;
  embeds?: (APIEmbed | EmbedBuilder)[];
}

export async function replyEphemeral(i: Interaction, content: string | SimpleReply) {
  const options = typeof content === 'string' ? { content } : content;
  if (i.deferred || i.replied) {
    await i.editReply(options);
  } else {
    await i.reply({ ...options, flags: MessageFlags.Ephemeral });
  }
}

/**
 * Проверяет права на управление и наличие подключения.
 * Возвращает плеер или null (ответ об отказе уже отправлен).
 */
export async function controlledPlayer(
  ctx: BotContext,
  i: Interaction,
  { requireConnected = true } = {},
): Promise<GuildPlayer | null> {
  const denial = controlDenial(i.member, ctx.config);
  if (denial) {
    await replyEphemeral(i, denial);
    return null;
  }
  const player = ctx.players.get(i.guildId);
  if (requireConnected && (!player || !player.isConnected)) {
    await replyEphemeral(i, 'Бот не в голосовом канале. Позовите его командой /join или /play.');
    return null;
  }
  const result = player ?? ctx.players.obtain(i.guildId);
  result.lastActor = i.member.displayName;
  return result;
}

/**
 * Плеер, подключённый к голосовому каналу участника (подключает при необходимости),
 * или текст отказа.
 */
export async function ensureConnected(
  ctx: BotContext,
  member: GuildMember,
  textChannelId: string | null,
): Promise<GuildPlayer | string> {
  const player = ctx.players.obtain(member.guild.id);
  const botChannel = member.guild.members.me?.voice.channelId;
  if (player.isConnected && botChannel) {
    const denial = controlDenial(member, ctx.config);
    if (denial) return denial;
  } else {
    const target = joinTarget(member, ctx.config);
    if ('error' in target) return target.error;
    try {
      await player.connect(target.channel);
    } catch (err) {
      ctx.log.warn({ err, guildId: member.guild.id }, 'Не удалось подключиться');
      return 'Не получилось подключиться к голосовому каналу. Попробуйте ещё раз.';
    }
  }
  if (textChannelId) player.textChannelId = textChannelId;
  player.lastActor = member.displayName;
  return player;
}

/** Подключает бота к каналу участника (если нужно). Возвращает плеер или null (ответ отправлен). */
export async function connectedPlayer(
  ctx: BotContext,
  i: Interaction,
): Promise<GuildPlayer | null> {
  const result = await ensureConnected(ctx, i.member, i.channelId);
  if (typeof result === 'string') {
    await replyEphemeral(i, result);
    return null;
  }
  return result;
}

/** Автодополнение трека: до 25 вариантов, значение — ID трека. */
export async function autocompleteTrack(ctx: BotContext, i: AutocompleteInteraction<'cached'>) {
  const query = i.options.getFocused();
  const choices = ctx.library.search(query, 25).map((t) => ({
    name: truncate(trackLabel(t), 100),
    value: t.id,
  }));
  await i.respond(choices);
}

export function libraryNotReady(ctx: BotContext): string | null {
  if (ctx.library.size > 0) return null;
  return ctx.library.isScanning
    ? 'Библиотека ещё сканируется, попробуйте через несколько секунд.'
    : 'В библиотеке нет треков. Положите MP3 в папку с музыкой и выполните /rescan.';
}

/** Автодополнение позиции в очереди: по номеру или названию; значение — позиция с единицы. */
export async function autocompleteQueuePosition(
  ctx: BotContext,
  i: AutocompleteInteraction<'cached'>,
) {
  const player = ctx.players.get(i.guildId);
  if (!player || player.queue.length === 0) {
    await i.respond([]);
    return;
  }
  const { tracks, current } = player.queue;
  const query = String(i.options.getFocused()).trim().toLowerCase();
  const items = tracks.map((id, index) => ({ index, track: ctx.library.get(id) }));
  let matches: typeof items;
  if (query === '') {
    const from = Math.max(0, Math.min(current - 2, tracks.length - 25));
    matches = items.slice(from, from + 25);
  } else if (/^\d+$/.test(query)) {
    matches = items.filter((x) => String(x.index + 1).startsWith(query));
  } else {
    matches = items.filter((x) => x.track?.searchKey.includes(query));
  }
  await i.respond(
    matches.slice(0, 25).map(({ index, track }) => ({
      name: truncate(
        `${index + 1}. ${track ? trackLabel(track) : '(файл удалён)'}${index === current ? ' ▶' : ''}`,
        100,
      ),
      value: index + 1,
    })),
  );
}

/** Переводит позицию пользователя (с единицы) в индекс очереди или возвращает null. */
export function positionToIndex(player: GuildPlayer, position: number): number | null {
  const index = position - 1;
  return Number.isInteger(index) && index >= 0 && index < player.queue.length ? index : null;
}
