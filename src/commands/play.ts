import { trackLabel } from '../format.js';
import type { Command } from './types.js';
import {
  autocompleteTrack,
  command,
  connectedPlayer,
  libraryNotReady,
  replyEphemeral,
} from './helpers.js';

export const play: Command = {
  data: command('play', 'Включить музыку или добавить трек в очередь').addStringOption((o) =>
    o
      .setName('track')
      .setDescription('Трек (начните вводить название). Без него — вся библиотека')
      .setAutocomplete(true),
  ),
  autocomplete: autocompleteTrack,
  async execute(ctx, i) {
    await i.deferReply({ flags: 'Ephemeral' });
    const query = i.options.getString('track');
    const existing = ctx.players.get(i.guildId);

    // Без параметра и на паузе — просто продолжаем.
    if (!query && existing?.isConnected && existing.isPausedByUser) {
      const player = await connectedPlayer(ctx, i);
      if (!player) return;
      player.resume();
      await replyEphemeral(i, '▶️ Продолжаю.');
      return;
    }

    const notReady = libraryNotReady(ctx);
    if (notReady) {
      await replyEphemeral(i, notReady);
      return;
    }

    const track = query ? ctx.library.resolve(query) : undefined;
    if (query && !track) {
      await replyEphemeral(i, `Трек «${query}» не найден. Список — /tracks.`);
      return;
    }

    const player = await connectedPlayer(ctx, i);
    if (!player) return;

    if (!track) {
      if (player.status === 'playing') {
        await replyEphemeral(i, 'Уже играет. Добавить трек — `/play track:<название>`.');
        return;
      }
      await player.playList(ctx.library.all().map((t) => t.id));
      await replyEphemeral(i, `▶️ Играю всю библиотеку: ${ctx.library.size} треков.`);
      return;
    }

    const { started } = await player.enqueue([track.id]);
    await replyEphemeral(
      i,
      started
        ? `▶️ Играет: **${trackLabel(track)}**`
        : `Добавлено в очередь (позиция ${player.queue.length}): **${trackLabel(track)}**`,
    );
  },
};
