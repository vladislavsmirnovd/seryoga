import { trackLine } from '../format.js';
import { nowPlayingEmbed } from '../views.js';
import type { Command } from './types.js';
import { command, replyEphemeral } from './helpers.js';

export const nowplaying: Command = {
  data: command('nowplaying', 'Что сейчас играет'),
  async execute(ctx, i) {
    const player = ctx.players.get(i.guildId);
    if (!player?.currentTrack) {
      await replyEphemeral(i, 'Сейчас ничего не играет.');
      return;
    }
    const embed = nowPlayingEmbed(player);
    const next = player.queue
      .upcoming(5)
      .map((id) => ctx.library.get(id))
      .filter((t) => t !== undefined)
      .map((t, n) => `\`${player.queue.current + n + 2}.\` ${trackLine(t)}`);
    if (next.length > 0) embed.addFields({ name: 'Дальше', value: next.join('\n') });
    await replyEphemeral(i, { embeds: [embed] });
  },
};
