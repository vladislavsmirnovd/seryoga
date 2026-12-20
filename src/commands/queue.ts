import { queueEmbed } from '../views.js';
import type { Command } from './types.js';
import { command, replyEphemeral } from './helpers.js';

export const queue: Command = {
  data: command('queue', 'Показать очередь').addIntegerOption((o) =>
    o.setName('page').setDescription('Номер страницы').setMinValue(1),
  ),
  async execute(ctx, i) {
    const player = ctx.players.get(i.guildId);
    if (!player || player.queue.length === 0) {
      await replyEphemeral(i, 'Очередь пуста. Включите музыку: /play.');
      return;
    }
    const page = i.options.getInteger('page') ?? undefined;
    await replyEphemeral(i, { embeds: [queueEmbed(player, ctx.library, page)] });
  },
};
