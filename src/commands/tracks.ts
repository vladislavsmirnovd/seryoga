import { EmbedBuilder } from 'discord.js';
import { clampPage, escapeMd, pageCount, trackLine } from '../format.js';
import type { Command } from './types.js';
import { command, libraryNotReady, replyEphemeral } from './helpers.js';

export const TRACKS_PER_PAGE = 15;

export const tracks: Command = {
  data: command('tracks', 'Список всех треков библиотеки')
    .addStringOption((o) =>
      o.setName('search').setDescription('Фильтр по названию, исполнителю или файлу'),
    )
    .addIntegerOption((o) => o.setName('page').setDescription('Номер страницы').setMinValue(1)),
  async execute(ctx, i) {
    const notReady = libraryNotReady(ctx);
    if (notReady) {
      await replyEphemeral(i, notReady);
      return;
    }
    const search = i.options.getString('search')?.trim() ?? '';
    const list = ctx.library.search(search);
    if (list.length === 0) {
      await replyEphemeral(i, `Ничего не найдено по запросу «${search}».`);
      return;
    }
    const page = clampPage(i.options.getInteger('page'), list.length, TRACKS_PER_PAGE);
    const start = (page - 1) * TRACKS_PER_PAGE;
    const lines = list
      .slice(start, start + TRACKS_PER_PAGE)
      .map((t, n) => `\`${start + n + 1}.\` ${trackLine(t)}`);
    const embed = new EmbedBuilder()
      .setTitle(search ? `Треки по запросу «${escapeMd(search)}»` : 'Все треки')
      .setDescription(lines.join('\n'))
      .setFooter({
        text: `Страница ${page} из ${pageCount(list.length, TRACKS_PER_PAGE)} · всего ${list.length}`,
      });
    await replyEphemeral(i, { embeds: [embed] });
  },
};
