import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  type MessageActionRowComponentBuilder,
} from 'discord.js';
import {
  clampPage,
  formatDuration,
  pageCount,
  trackLabel,
  trackLine,
  truncate,
} from '../../format.js';
import type { Library } from '../../library/library.js';
import { panelId } from '../ids.js';
import { PANEL_COLOR, type PanelMessage } from '../render.js';

export const LIBRARY_PER_PAGE = 15;
const SEARCH_TITLE = /^Треки по запросу «(.*)»$/s;

/** Поисковый запрос хранится в заголовке окна: так он переживает перезапуск бота. */
export function libraryTitle(query: string): string {
  return query ? truncate(`Треки по запросу «${query}»`, 256) : 'Все треки';
}

export function queryFromTitle(title: string | null | undefined): string {
  return SEARCH_TITLE.exec(title ?? '')?.[1] ?? '';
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

/** Эфемерный браузер библиотеки. */
export function renderLibraryView(
  library: Library,
  query: string,
  pageArg = 1,
  selectedId?: string,
  notice?: string,
): PanelMessage {
  const list = library.search(query);
  const page = clampPage(pageArg, list.length, LIBRARY_PER_PAGE);
  const pages = pageCount(list.length, LIBRARY_PER_PAGE);
  const start = (page - 1) * LIBRARY_PER_PAGE;
  const items = list.slice(start, start + LIBRARY_PER_PAGE);
  const selected = selectedId ? library.get(selectedId) : undefined;

  const embed = new EmbedBuilder()
    .setColor(PANEL_COLOR)
    .setTitle(libraryTitle(query))
    .setDescription(
      items.length > 0
        ? items.map((t, n) => `\`${start + n + 1}.\` ${trackLine(t)}`).join('\n')
        : query
          ? 'Ничего не найдено.'
          : 'В библиотеке нет треков.',
    )
    .setFooter({ text: `Страница ${page} из ${pages} · треков: ${list.length}` });
  if (selected) embed.addFields({ name: 'Выбран', value: trackLabel(selected) });
  if (notice) embed.addFields({ name: '\u200b', value: notice });

  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];
  if (items.length > 0) {
    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(panelId('lsel', page))
          .setPlaceholder('Выберите трек')
          .addOptions(
            items.map((t, n) => ({
              label: truncate(`${start + n + 1}. ${trackLabel(t)}`, 100),
              description: truncate(`${formatDuration(t.durationSec)} · ${t.relPath}`, 100),
              value: t.id,
              default: t.id === selected?.id,
            })),
          ),
      ),
    );
  }
  if (selected) {
    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        btn(panelId('ladd', selected.id), '➕', 'В конец очереди'),
        btn(panelId('lnext', selected.id), '⏭️', 'Следующим'),
        btn(panelId('lplay', selected.id), '▶️', 'Играть сейчас', false, ButtonStyle.Success),
      ),
    );
  }
  const nav = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    btn(panelId('lpage', page - 1), '◀️', 'Назад', page <= 1),
    btn(panelId('lpage', page + 1), '▶️', 'Вперёд', page >= pages),
    btn(panelId('lsearch'), '🔍', 'Поиск'),
  );
  if (query) nav.addComponents(btn(panelId('lclear'), '✖️', 'Сбросить поиск'));
  nav.addComponents(
    btn(panelId('laddall'), '📥', 'Добавить всё', list.length === 0, ButtonStyle.Primary),
  );
  rows.push(nav);
  return { embeds: [embed], components: rows };
}
