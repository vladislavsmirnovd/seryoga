import { trackLabel } from '../format.js';
import type { Command } from './types.js';
import {
  autocompleteQueuePosition,
  command,
  controlledPlayer,
  positionToIndex,
  replyEphemeral,
} from './helpers.js';

export const remove: Command = {
  data: command('remove', 'Убрать трек из очереди').addIntegerOption((o) =>
    o
      .setName('position')
      .setDescription('Позиция (номер из /queue)')
      .setRequired(true)
      .setMinValue(1)
      .setAutocomplete(true),
  ),
  autocomplete: autocompleteQueuePosition,
  async execute(ctx, i) {
    const player = await controlledPlayer(ctx, i);
    if (!player) return;
    const index = positionToIndex(player, i.options.getInteger('position', true));
    if (index === null) {
      await replyEphemeral(i, `Неверная позиция. В очереди ${player.queue.length} треков.`);
      return;
    }
    await i.deferReply({ flags: 'Ephemeral' });
    const track = ctx.library.get(player.queue.tracks[index]!);
    const wasCurrent = index === player.queue.current;
    await player.remove(index);
    const label = track ? trackLabel(track) : 'трек';
    await replyEphemeral(
      i,
      wasCurrent
        ? `🗑️ Убран текущий трек **${label}**, играет следующий.`
        : `🗑️ Убран **${label}**.`,
    );
  },
};
