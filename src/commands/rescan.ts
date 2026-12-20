import type { Command } from './types.js';
import { command, replyEphemeral } from './helpers.js';
import { isDj } from '../permissions.js';

export const rescan: Command = {
  data: command('rescan', 'Перечитать папку с музыкой (администратор или DJ)'),
  async execute(ctx, i) {
    if (!isDj(i.member, ctx.config)) {
      await replyEphemeral(i, 'Пересканировать библиотеку может только администратор или DJ.');
      return;
    }
    await i.deferReply({ flags: 'Ephemeral' });
    const r = await ctx.library.rescan();
    if (r.removed.length > 0) {
      const removed = new Set(r.removed);
      await Promise.all([...ctx.players.all()].map((p) => p.onTracksRemoved(removed)));
    }
    ctx.log.info(
      { guildId: i.guildId, ...r, removed: r.removed.length },
      'Библиотека пересканирована',
    );
    await replyEphemeral(
      i,
      `Готово: ${r.total} треков (новых: ${r.added}, удалено: ${r.removed.length}) за ${(r.durationMs / 1000).toFixed(1)} с.`,
    );
  },
};
