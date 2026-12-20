import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type MessageActionRowComponentBuilder,
} from 'discord.js';
import { escapeMd, formatDuration, trackLabel, trackLine, truncate } from '../format.js';
import type { Library } from '../library/library.js';
import type { GuildPlayer } from '../player/guildPlayer.js';
import type { RepeatMode } from '../player/queue.js';
import { REPEAT_LABELS, STATUS_LABELS } from '../views.js';
import { panelId } from './ids.js';

export const PANEL_COLOR = 0x5865f2;
const OFFLINE_COLOR = 0x80848e;

const REPEAT_BUTTON: Record<RepeatMode, { emoji: string; label: string }> = {
  off: { emoji: '🔁', label: 'Повтор: выкл' },
  track: { emoji: '🔂', label: 'Повтор: трек' },
  queue: { emoji: '🔁', label: 'Повтор: очередь' },
};

export interface PanelMessage {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<MessageActionRowComponentBuilder>[];
}

export interface PanelRenderOptions {
  /** Бот выключается: панель серая, кнопки отключены. */
  offline?: boolean;
  /** Короткое уведомление (например, о пропущенном треке). */
  notice?: string;
}

function button(
  id: string,
  emoji: string,
  label: string,
  { disabled = false, style = ButtonStyle.Secondary } = {},
): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(id)
    .setEmoji(emoji)
    .setLabel(label)
    .setStyle(style)
    .setDisabled(disabled);
}

/** Сообщение панели: embed «Сейчас играет» и два ряда кнопок. */
export function renderPanel(
  player: GuildPlayer | undefined,
  library: Library,
  { offline = false, notice }: PanelRenderOptions = {},
): PanelMessage {
  const embed = new EmbedBuilder().setColor(offline ? OFFLINE_COLOR : PANEL_COLOR);
  const track = player?.currentTrack;
  const status = player?.status ?? 'stopped';
  const repeat = player?.repeat ?? 'off';
  const queue = player?.queue;

  if (offline) {
    embed
      .setTitle('seryoga офлайн')
      .setDescription('Бот выключен или перезапускается. Панель оживёт, когда он вернётся.');
  } else if (track && queue) {
    embed
      .setTitle('Сейчас играет')
      .setDescription(
        `**${escapeMd(truncate(trackLabel(track), 200))}**\n\`${formatDuration(track.durationSec)}\``,
      )
      .addFields(
        { name: 'Состояние', value: STATUS_LABELS[status], inline: true },
        { name: 'Повтор', value: REPEAT_LABELS[repeat], inline: true },
        { name: 'В очереди', value: `${queue.current + 1} из ${queue.length}`, inline: true },
      );
    const next = queue
      .upcoming(5)
      .map((id) => library.get(id))
      .filter((t) => t !== undefined)
      .map((t, n) => `\`${queue.current + n + 2}.\` ${trackLine(t, 60)}`);
    embed.addFields({
      name: 'Дальше',
      value:
        next.length > 0
          ? next.join('\n')
          : repeat === 'queue'
            ? 'Очередь начнётся сначала'
            : 'Очередь закончится',
    });
  } else {
    embed
      .setTitle('Ничего не играет')
      .setDescription(
        `Нажмите «Играть», чтобы включить всю библиотеку (${library.size} треков), ` +
          'или выберите трек в «Все треки».',
      )
      .addFields({ name: 'Повтор', value: REPEAT_LABELS[repeat], inline: true });
  }

  if (notice && !offline) embed.addFields({ name: 'Внимание', value: notice });
  if (player?.lastActor && !offline) {
    embed.setFooter({ text: `Последнее действие: ${player.lastActor}` });
  }

  const active = !offline && queue !== undefined && queue.isActive;
  const hasQueue = !offline && queue !== undefined && queue.length > 0;
  const toggle =
    status === 'playing'
      ? button(panelId('toggle'), '⏸️', 'Пауза', { disabled: offline })
      : status === 'paused'
        ? button(panelId('toggle'), '▶️', 'Продолжить', {
            disabled: offline,
            style: ButtonStyle.Success,
          })
        : button(panelId('toggle'), '▶️', 'Играть', {
            disabled: offline || library.size === 0,
            style: ButtonStyle.Success,
          });

  const row1 = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    button(panelId('prev'), '⏮️', 'Предыдущий', { disabled: !hasQueue }),
    toggle,
    button(panelId('next'), '⏭️', 'Следующий', { disabled: !active }),
    button(panelId('stop'), '⏹️', 'Стоп', {
      disabled: !hasQueue,
      style: ButtonStyle.Danger,
    }),
  );
  const rb = REPEAT_BUTTON[repeat];
  const row2 = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    button(panelId('repeat'), rb.emoji, rb.label, {
      disabled: offline,
      style: repeat === 'off' ? ButtonStyle.Secondary : ButtonStyle.Primary,
    }),
    button(panelId('shuffle'), '🔀', 'Перемешать', {
      disabled: offline || !queue || queue.upcoming().length < 2,
    }),
    button(panelId('queue'), '📜', 'Очередь', { disabled: offline }),
    button(panelId('tracks'), '🎵', 'Все треки', { disabled: offline }),
  );
  return { embeds: [embed], components: [row1, row2] };
}
