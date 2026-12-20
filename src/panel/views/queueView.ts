import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  type MessageActionRowComponentBuilder,
} from 'discord.js';
import { formatDuration, pageCount, trackLabel, truncate } from '../../format.js';
import type { Library } from '../../library/library.js';
import type { GuildPlayer } from '../../player/guildPlayer.js';
import { QUEUE_PER_PAGE, currentPage, queueEmbed } from '../../views.js';
import { panelId } from '../ids.js';
import type { PanelMessage } from '../render.js';

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;

export interface QueueSelection {
  /** Позиция с единицы. */
  pos: number;
  id: string;
}

function btn(
  id: string,
  emoji: string,
  label: string,
  disabled = false,
  style = ButtonStyle.Secondary,
) {
  return new ButtonBuilder()
    .setCustomId(id)
    .setEmoji(emoji)
    .setLabel(label)
    .setStyle(style)
    .setDisabled(disabled);
}

/** Страница, на которой стоит позиция (с единицы). */
export function pageOfPosition(pos: number): number {
  return Math.floor((pos - 1) / QUEUE_PER_PAGE) + 1;
}

/** Проверяет, что выбранный трек всё ещё стоит на своей позиции. */
export function selectionValid(player: GuildPlayer, sel: QueueSelection | undefined): boolean {
  return sel !== undefined && player.queue.tracks[sel.pos - 1] === sel.id;
}

/** Эфемерное окно управления очередью. */
export function renderQueueView(
  player: GuildPlayer,
  library: Library,
  pageArg?: number,
  selection?: QueueSelection,
  notice?: string,
): PanelMessage {
  const { tracks, current } = player.queue;
  const pages = pageCount(tracks.length, QUEUE_PER_PAGE);
  const sel = selectionValid(player, selection) ? selection : undefined;
  const page = Math.min(
    Math.max(1, pageArg ?? (sel ? pageOfPosition(sel.pos) : currentPage(player))),
    pages,
  );
  const embed = queueEmbed(player, library, page);
  if (sel) {
    const t = library.get(sel.id);
    embed.addFields({ name: 'Выбран', value: `${sel.pos}. ${t ? trackLabel(t) : sel.id}` });
  }
  if (notice) embed.addFields({ name: '\u200b', value: notice });

  const rows: Row[] = [];
  const start = (page - 1) * QUEUE_PER_PAGE;
  const items = tracks.slice(start, start + QUEUE_PER_PAGE);
  if (items.length > 0) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId(panelId('qsel', page))
      .setPlaceholder('Выберите трек, чтобы управлять им')
      .addOptions(
        items.map((id, n) => {
          const pos = start + n + 1;
          const t = library.get(id);
          return {
            label: truncate(`${pos}. ${t ? trackLabel(t) : '(файл удалён)'}`, 100),
            description: `${formatDuration(t?.durationSec)}${pos - 1 === current ? ' · сейчас играет' : ''}`,
            value: `${pos}:${id}`,
            default: sel?.pos === pos,
          };
        }),
      );
    rows.push(new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu));
  }
  if (sel) {
    const index = sel.pos - 1;
    const isCurrent = index === current;
    const alreadyNext = current >= 0 && index === current + 1;
    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        btn(panelId('qup', sel.pos, sel.id), '⬆️', 'Выше', sel.pos <= 1),
        btn(panelId('qdown', sel.pos, sel.id), '⬇️', 'Ниже', sel.pos >= tracks.length),
        btn(
          panelId('qnext', sel.pos, sel.id),
          '⏭️',
          'Играть следующим',
          isCurrent || alreadyNext || current < 0,
        ),
        btn(
          panelId('qplay', sel.pos, sel.id),
          '▶️',
          'Играть сейчас',
          isCurrent,
          ButtonStyle.Success,
        ),
        btn(panelId('qdel', sel.pos, sel.id), '🗑️', 'Удалить', false, ButtonStyle.Danger),
      ),
    );
  }
  rows.push(
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      btn(panelId('qpage', page - 1), '◀️', 'Назад', page <= 1),
      btn(panelId('qpage', page + 1), '▶️', 'Вперёд', page >= pages),
      btn(panelId('qmove', sel?.pos ?? 0), '↕️', 'Переместить…', tracks.length < 2),
      btn(panelId('qpage', page), '🔄', 'Обновить'),
    ),
  );
  return { embeds: [embed], components: rows };
}
