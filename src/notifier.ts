import type { Client } from 'discord.js';
import type { Logger } from './logger.js';
import type { GuildPlayer } from './player/guildPlayer.js';

/** Через сколько удалять короткие уведомления, чтобы не засорять канал. */
const NOTICE_TTL_MS = 60_000;

/** Короткое сообщение в текстовый канал, откуда последний раз звали бота (если панели нет). */
export async function sendChannelNotice(
  client: Client,
  player: GuildPlayer,
  text: string,
  log: Logger,
): Promise<void> {
  if (!player.textChannelId) return;
  try {
    const channel = await client.channels.fetch(player.textChannelId);
    if (!channel?.isSendable()) return;
    const msg = await channel.send({ content: text, allowedMentions: { parse: [] } });
    setTimeout(() => void msg.delete().catch(() => {}), NOTICE_TTL_MS).unref();
  } catch (err) {
    log.debug({ err, guildId: player.guildId }, 'Не удалось отправить уведомление');
  }
}
