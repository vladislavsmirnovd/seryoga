import type { Command } from './types.js';
import { command, controlledPlayer, replyEphemeral } from './helpers.js';

export const shuffle: Command = {
  data: command('shuffle', 'Перемешать оставшуюся часть очереди'),
  async execute(ctx, i) {
    const player = await controlledPlayer(ctx, i);
    if (!player) return;
    const count = player.queue.upcoming().length;
    if (count < 2) {
      await replyEphemeral(i, 'Перемешивать нечего: в очереди меньше двух следующих треков.');
      return;
    }
    player.shuffle();
    await replyEphemeral(i, `🔀 Перемешано треков: ${count}.`);
  },
};
