import { trackLabel } from '../format.js';
import type { Command } from './types.js';
import { command, controlledPlayer, replyEphemeral } from './helpers.js';

export const skip: Command = {
  data: command('skip', 'Следующий трек'),
  async execute(ctx, i) {
    const player = await controlledPlayer(ctx, i);
    if (!player) return;
    await i.deferReply({ flags: 'Ephemeral' });
    const ok = await player.skip();
    const track = player.currentTrack;
    await replyEphemeral(
      i,
      ok && track ? `⏭️ Играет: **${trackLabel(track)}**` : '⏹️ Очередь закончилась.',
    );
  },
};
