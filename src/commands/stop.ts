import type { Command } from './types.js';
import { command, controlledPlayer, replyEphemeral } from './helpers.js';

export const stop: Command = {
  data: command('stop', 'Остановить музыку и очистить очередь (бот остаётся в канале)'),
  async execute(ctx, i) {
    const player = await controlledPlayer(ctx, i);
    if (!player) return;
    player.stop();
    await replyEphemeral(i, '⏹️ Остановлено, очередь очищена.');
  },
};
