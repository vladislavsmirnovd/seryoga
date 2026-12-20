import type { Track } from './library/types.js';

export function formatDuration(sec: number | undefined): string {
  if (sec === undefined || !Number.isFinite(sec)) return '--:--';
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** «Исполнитель — Название» или просто название. */
export function trackLabel(track: Track): string {
  return track.artist ? `${track.artist} — ${track.title}` : track.title;
}

/** Экранирует markdown Discord, чтобы названия треков не ломали разметку. */
export function escapeMd(text: string): string {
  return text.replace(/([\\*_~`|>[\]()#-])/g, '\\$1');
}

export function trackLine(track: Track, maxLen = 80): string {
  return `${escapeMd(truncate(trackLabel(track), maxLen))} \`${formatDuration(track.durationSec)}\``;
}

export function pageCount(total: number, perPage: number): number {
  return Math.max(1, Math.ceil(total / perPage));
}

/** Нормализует номер страницы (с единицы) в допустимый диапазон. */
export function clampPage(page: number | null | undefined, total: number, perPage: number): number {
  const pages = pageCount(total, perPage);
  return Math.min(Math.max(1, page ?? 1), pages);
}
