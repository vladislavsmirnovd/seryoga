import type { Command } from './types.js';
import { command, controlledPlayer, replyEphemeral } from './helpers.js';

export const pause: Command = {
  data: command('pause', 'Поставить на паузу'),
  async execute(ctx, i) {
    const player = await controlledPlayer(ctx, i);
    if (!player) return;
    await replyEphemeral(i, (await player.pause()) ? '⏸️ Пауза.' : 'Сейчас ничего не играет.');
  },
};
