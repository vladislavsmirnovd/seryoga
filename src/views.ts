import { EmbedBuilder } from 'discord.js';
import { clampPage, formatDuration, pageCount, trackLabel, trackLine, escapeMd } from './format.js';
import type { Library } from './library/library.js';
import type { GuildPlayer, PlayerStatus } from './player/guildPlayer.js';
import type { RepeatMode } from './player/queue.js';

export const QUEUE_PER_PAGE = 10;

export const REPEAT_LABELS: Record<RepeatMode, string> = {
  off: 'выкл',
  track: 'текущий трек',
  queue: 'вся очередь',
};

export const STATUS_LABELS: Record<PlayerStatus, string> = {
  playing: '▶️ играет',
  paused: '⏸️ пауза',
  stopped: '⏹️ остановлено',
};

const COLOR = 0x5865f2;

/** Страница, на которой находится текущий трек (с единицы). */
export function currentPage(player: GuildPlayer): number {
  return player.queue.current < 0 ? 1 : Math.floor(player.queue.current / QUEUE_PER_PAGE) + 1;
}

export function queueEmbed(player: GuildPlayer, library: Library, page?: number): EmbedBuilder {
  const { tracks, current } = player.queue;
  const embed = new EmbedBuilder().setColor(COLOR).setTitle('Очередь');
  if (tracks.length === 0) {
    return embed.setDescription('Очередь пуста. Добавьте трек: `/play track:<название>`.');
  }
  const p = clampPage(page ?? currentPage(player), tracks.length, QUEUE_PER_PAGE);
  const start = (p - 1) * QUEUE_PER_PAGE;
  const lines = tracks.slice(start, start + QUEUE_PER_PAGE).map((id, n) => {
    const index = start + n;
    const track = library.get(id);
    const text = track ? trackLine(track) : '*(файл удалён)*';
    const pos = `\`${String(index + 1).padStart(2)}.\``;
    return index === current ? `${pos} ▶️ **${text}**` : `${pos} ${text}`;
  });
  const position =
    current >= 0 ? `Трек ${current + 1} из ${tracks.length}` : `${tracks.length} в очереди`;
  return embed.setDescription(lines.join('\n')).setFooter({
    text: `${position} · повтор: ${REPEAT_LABELS[player.repeat]} · стр. ${p} из ${pageCount(tracks.length, QUEUE_PER_PAGE)}`,
  });
}

function progressBar(elapsedSec: number, totalSec: number | undefined, width = 16): string {
  if (!totalSec) return '';
  const filled = Math.min(width, Math.round((elapsedSec / totalSec) * width));
  return `${'▰'.repeat(filled)}${'▱'.repeat(width - filled)}`;
}

export function nowPlayingEmbed(player: GuildPlayer): EmbedBuilder {
  const track = player.currentTrack;
  const embed = new EmbedBuilder().setColor(COLOR).setTitle('Сейчас играет');
  if (!track) {
    return embed.setDescription('Ничего не играет.').addFields({
      name: 'Повтор',
      value: REPEAT_LABELS[player.repeat],
      inline: true,
    });
  }
  const elapsed = player.elapsedMs / 1000;
  const bar = progressBar(elapsed, track.durationSec);
  return embed
    .setDescription(
      `**${escapeMd(trackLabel(track))}**\n${bar ? `${bar}\n` : ''}` +
        `\`${formatDuration(elapsed)} / ${formatDuration(track.durationSec)}\``,
    )
    .addFields(
      { name: 'Состояние', value: STATUS_LABELS[player.status], inline: true },
      { name: 'Повтор', value: REPEAT_LABELS[player.repeat], inline: true },
      {
        name: 'В очереди',
        value: `${player.queue.current + 1} из ${player.queue.length}`,
        inline: true,
      },
    );
}
