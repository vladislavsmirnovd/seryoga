import type { Command } from './types.js';
import { command, connectedPlayer, replyEphemeral } from './helpers.js';

export const join: Command = {
  data: command('join', 'Позвать бота в ваш голосовой канал'),
  async execute(ctx, i) {
    await i.deferReply({ flags: 'Ephemeral' });
    const player = await connectedPlayer(ctx, i);
    if (!player) return;
    await replyEphemeral(i, `Подключился к <#${player.channelId}>. Включить музыку — /play.`);
  },
};
