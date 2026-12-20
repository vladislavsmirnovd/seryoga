import type { Command } from './types.js';
import { command, controlledPlayer, replyEphemeral } from './helpers.js';

export const resume: Command = {
  data: command('resume', 'Продолжить воспроизведение'),
  async execute(ctx, i) {
    const player = await controlledPlayer(ctx, i);
    if (!player) return;
    await replyEphemeral(i, player.resume() ? '▶️ Продолжаю.' : 'Нечего продолжать.');
  },
};
