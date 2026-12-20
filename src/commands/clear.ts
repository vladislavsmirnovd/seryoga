import type { Command } from './types.js';
import { command, controlledPlayer, replyEphemeral } from './helpers.js';

export const clear: Command = {
  data: command('clear', 'Очистить очередь (текущий трек доиграет)'),
  async execute(ctx, i) {
    const player = await controlledPlayer(ctx, i);
    if (!player) return;
    const removed = player.queue.length - (player.queue.isActive ? 1 : 0);
    player.clearUpcoming();
    await replyEphemeral(i, `🧹 Очередь очищена (убрано треков: ${removed}).`);
  },
};
