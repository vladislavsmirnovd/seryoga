import { trackLabel } from '../format.js';
import type { Command } from './types.js';
import {
  autocompleteTrack,
  command,
  connectedPlayer,
  libraryNotReady,
  replyEphemeral,
} from './helpers.js';

export const playnext: Command = {
  data: command('playnext', 'Поставить трек сразу после текущего').addStringOption((o) =>
    o
      .setName('track')
      .setDescription('Трек (начните вводить название)')
      .setRequired(true)
      .setAutocomplete(true),
  ),
  autocomplete: autocompleteTrack,
  async execute(ctx, i) {
    await i.deferReply({ flags: 'Ephemeral' });
    const notReady = libraryNotReady(ctx);
    if (notReady) {
      await replyEphemeral(i, notReady);
      return;
    }
    const query = i.options.getString('track', true);
    const track = ctx.library.resolve(query);
    if (!track) {
      await replyEphemeral(i, `Трек «${query}» не найден. Список — /tracks.`);
      return;
    }
    const player = await connectedPlayer(ctx, i);
    if (!player) return;
    const { started } = await player.enqueueNext(track.id);
    await replyEphemeral(
      i,
      started ? `▶️ Играет: **${trackLabel(track)}**` : `⏭️ Следующим: **${trackLabel(track)}**`,
    );
  },
};
