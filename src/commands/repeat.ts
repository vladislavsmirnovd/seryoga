import type { RepeatMode } from '../player/queue.js';
import { REPEAT_LABELS } from '../views.js';
import type { Command } from './types.js';
import { command, controlledPlayer, replyEphemeral } from './helpers.js';

export const repeat: Command = {
  data: command('repeat', 'Режим повтора').addStringOption((o) =>
    o
      .setName('mode')
      .setDescription('Что повторять')
      .setRequired(true)
      .addChoices(
        { name: 'Выключить', value: 'off' },
        { name: 'Текущий трек', value: 'track' },
        { name: 'Всю очередь', value: 'queue' },
      ),
  ),
  async execute(ctx, i) {
    const player = await controlledPlayer(ctx, i, { requireConnected: false });
    if (!player) return;
    const mode = i.options.getString('mode', true) as RepeatMode;
    player.setRepeat(mode);
    await replyEphemeral(i, `🔁 Повтор: ${REPEAT_LABELS[mode]}.`);
  },
};
