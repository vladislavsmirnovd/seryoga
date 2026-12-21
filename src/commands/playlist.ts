import { truncate } from '../format.js';
import type { Command } from './types.js';
import { command, connectedPlayer, replyEphemeral } from './helpers.js';

export const playlist: Command = {
  data: command('playlist', 'Включить сохранённый плейлист (создаются в веб-панели)')
    .addStringOption((o) =>
      o
        .setName('name')
        .setDescription('Плейлист (начните вводить название)')
        .setRequired(true)
        .setAutocomplete(true),
    )
    .addStringOption((o) =>
      o
        .setName('mode')
        .setDescription('Как добавить: по умолчанию — в конец очереди')
        .addChoices(
          { name: 'В конец очереди', value: 'add' },
          { name: 'Заменить очередь', value: 'replace' },
        ),
    ),
  async autocomplete(ctx, i) {
    const q = i.options.getFocused().toLowerCase();
    await i.respond(
      ctx.playlists
        .list()
        .filter((p) => p.name.toLowerCase().includes(q))
        .slice(0, 25)
        .map((p) => ({ name: truncate(`${p.name} (${p.trackIds.length})`, 100), value: p.id })),
    );
  },
  async execute(ctx, i) {
    await i.deferReply({ flags: 'Ephemeral' });
    const found = ctx.playlists.find(i.options.getString('name', true));
    if (!found) {
      await replyEphemeral(i, 'Такого плейлиста нет. Плейлисты создаются в веб-панели.');
      return;
    }
    const ids = found.trackIds.filter((id) => ctx.library.get(id));
    if (ids.length === 0) {
      await replyEphemeral(i, `В плейлисте «${found.name}» нет доступных треков.`);
      return;
    }
    const player = await connectedPlayer(ctx, i);
    if (!player) return;
    const skipped = found.trackIds.length - ids.length;
    const tail = skipped > 0 ? ` (пропущено — файла нет: ${skipped})` : '';
    if (i.options.getString('mode') === 'replace') {
      await player.playList(ids);
      await replyEphemeral(i, `▶️ Играю плейлист «${found.name}»: ${ids.length} треков${tail}.`);
      return;
    }
    const { started } = await player.enqueue(ids);
    await replyEphemeral(
      i,
      `${started ? '▶️ Играю' : 'Добавил в очередь'} плейлист «${found.name}»: ${ids.length} треков${tail}.`,
    );
  },
};
