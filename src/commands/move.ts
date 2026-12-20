import { trackLabel } from '../format.js';
import type { Command } from './types.js';
import {
  autocompleteQueuePosition,
  command,
  controlledPlayer,
  positionToIndex,
  replyEphemeral,
} from './helpers.js';

export const move: Command = {
  data: command('move', 'Переставить трек в очереди')
    .addIntegerOption((o) =>
      o
        .setName('from')
        .setDescription('С какой позиции (номер из /queue)')
        .setRequired(true)
        .setMinValue(1)
        .setAutocomplete(true),
    )
    .addIntegerOption((o) =>
      o
        .setName('to')
        .setDescription('На какую позицию')
        .setRequired(true)
        .setMinValue(1)
        .setAutocomplete(true),
    ),
  autocomplete: autocompleteQueuePosition,
  async execute(ctx, i) {
    const player = await controlledPlayer(ctx, i);
    if (!player) return;
    const from = positionToIndex(player, i.options.getInteger('from', true));
    const to = positionToIndex(player, i.options.getInteger('to', true));
    if (from === null || to === null) {
      await replyEphemeral(i, `Неверная позиция. В очереди ${player.queue.length} треков.`);
      return;
    }
    const id = player.queue.tracks[from]!;
    player.move(from, to);
    const track = ctx.library.get(id);
    await replyEphemeral(
      i,
      `↕️ **${track ? trackLabel(track) : id}** перемещён: ${from + 1} → ${to + 1}.`,
    );
  },
};
