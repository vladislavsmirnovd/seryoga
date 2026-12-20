import type { Client } from 'discord.js';
import { trackLabel } from './format.js';
import type { Logger } from './logger.js';
import type { GuildPlayer } from './player/guildPlayer.js';

/** Через сколько удалять короткие уведомления, чтобы не засорять канал. */
const NOTICE_TTL_MS = 60_000;

/** Короткие уведомления в текстовый канал (на этапе панели переедут в неё). */
export function attachNotifier(client: Client, player: GuildPlayer, log: Logger): void {
  const send = async (text: string) => {
    if (!player.textChannelId) return;
    try {
      const channel = await client.channels.fetch(player.textChannelId);
      if (!channel?.isSendable()) return;
      const msg = await channel.send({ content: text, allowedMentions: { parse: [] } });
      setTimeout(() => void msg.delete().catch(() => {}), NOTICE_TTL_MS).unref();
    } catch (err) {
      log.debug({ err, guildId: player.guildId }, 'Не удалось отправить уведомление');
    }
  };
  player.on('trackError', (track) => {
    void send(
      `⚠️ Пропущен трек ${track ? `«${trackLabel(track)}»` : ''}: не удалось воспроизвести.`,
    );
  });
  player.on('tooManyErrors', () => {
    void send('⛔ Несколько треков подряд не воспроизводятся — остановился. Проверьте файлы.');
  });
}
