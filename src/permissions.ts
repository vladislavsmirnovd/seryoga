import { PermissionFlagsBits, type GuildMember, type VoiceBasedChannel } from 'discord.js';
import type { Config } from './config.js';

export const MSG_JOIN_BOT_CHANNEL = 'Зайдите в голосовой канал бота.';
export const MSG_JOIN_ANY_CHANNEL = 'Сначала зайдите в голосовой канал.';

/** DJ: роль DJ_ROLE_ID или права администратора сервера. */
export function isDj(member: GuildMember, config: Pick<Config, 'djRoleId'>): boolean {
  if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
  return config.djRoleId !== undefined && member.roles.cache.has(config.djRoleId);
}

function botChannelId(member: GuildMember): string | null {
  return member.guild.members.me?.voice.channelId ?? null;
}

/**
 * Может ли участник управлять плеером. Возвращает текст отказа или null.
 * Управлять можно из голосового канала бота; DJ — откуда угодно.
 */
export function controlDenial(
  member: GuildMember,
  config: Pick<Config, 'djRoleId'>,
): string | null {
  if (isDj(member, config)) return null;
  const botChannel = botChannelId(member);
  if (!botChannel) return member.voice.channelId ? null : MSG_JOIN_ANY_CHANNEL;
  return member.voice.channelId === botChannel ? null : MSG_JOIN_BOT_CHANNEL;
}

function humansIn(channel: VoiceBasedChannel): number {
  return channel.members.filter((m) => !m.user.bot).size;
}

/**
 * Канал, куда боту нужно зайти по команде участника, или текст отказа.
 * Если бот уже в другом канале, перейти можно только DJ или когда там никого нет.
 */
export function joinTarget(
  member: GuildMember,
  config: Pick<Config, 'djRoleId'>,
): { channel: VoiceBasedChannel } | { error: string } {
  const channel = member.voice.channel;
  if (!channel) return { error: MSG_JOIN_ANY_CHANNEL };
  const current = member.guild.members.me?.voice.channel;
  if (current && current.id !== channel.id && humansIn(current) > 0 && !isDj(member, config)) {
    return { error: `Бот уже играет в ${current.toString()}. ${MSG_JOIN_BOT_CHANNEL}` };
  }
  if (!channel.joinable) return { error: 'У бота нет прав зайти в этот голосовой канал.' };
  const me = member.guild.members.me;
  if (me && !channel.permissionsFor(me).has(PermissionFlagsBits.Speak))
    return { error: 'У бота нет права говорить в этом голосовом канале.' };
  return { channel };
}
