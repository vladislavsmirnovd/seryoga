import type { Command } from './types.js';
import { command, controlledPlayer, replyEphemeral } from './helpers.js';

export const leave: Command = {
  data: command('leave', 'Остановить музыку, очистить очередь и выйти из канала'),
  async execute(ctx, i) {
    const player = await controlledPlayer(ctx, i);
    if (!player) return;
    player.leave();
    await replyEphemeral(i, 'Вышел из голосового канала.');
  },
};
