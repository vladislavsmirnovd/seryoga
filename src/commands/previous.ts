import { trackLabel } from '../format.js';
import type { Command } from './types.js';
import { command, controlledPlayer, replyEphemeral } from './helpers.js';

export const previous: Command = {
  data: command('previous', 'Предыдущий трек (или текущий сначала, если прошло больше 5 с)'),
  async execute(ctx, i) {
    const player = await controlledPlayer(ctx, i);
    if (!player) return;
    await i.deferReply({ flags: 'Ephemeral' });
    const ok = await player.previous();
    const track = player.currentTrack;
    await replyEphemeral(i, ok && track ? `⏮️ Играет: **${trackLabel(track)}**` : 'Очередь пуста.');
  },
};
