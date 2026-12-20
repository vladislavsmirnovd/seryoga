import { controlDenial } from '../permissions.js';
import type { Command } from './types.js';
import { command, replyEphemeral } from './helpers.js';

export const panel: Command = {
  data: command('panel', 'Опубликовать панель управления в этом канале (старая удаляется)'),
  async execute(ctx, i) {
    const denial = controlDenial(i.member, ctx.config);
    if (denial) {
      await replyEphemeral(i, denial);
      return;
    }
    const channel = i.channel;
    if (!channel) {
      await replyEphemeral(i, 'Не вижу этот канал. Проверьте права бота.');
      return;
    }
    const missing = ctx.panels.missingPermissions(channel);
    if (missing) {
      await replyEphemeral(i, missing);
      return;
    }
    await i.deferReply({ flags: 'Ephemeral' });
    await ctx.panels.publish(channel);
    await replyEphemeral(i, 'Панель опубликована. Закрепите сообщение, чтобы не потерять его.');
  },
};
