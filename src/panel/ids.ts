/**
 * custom_id компонентов панели: `panel:<действие>[:<аргумент>...]`.
 * Аргументы — только номера страниц/позиций и ID треков, длина не больше 100 символов.
 */

export const PANEL_PREFIX = 'panel';

export type PanelAction =
  // Главная панель
  | 'prev'
  | 'toggle'
  | 'next'
  | 'stop'
  | 'repeat'
  | 'shuffle'
  | 'queue'
  | 'tracks'
  // Окно «Очередь»
  | 'qpage' // :<страница>
  | 'qsel' // :<страница> (меню; значение — <позиция>:<ID>)
  | 'qup' // :<позиция>:<ID>
  | 'qdown'
  | 'qnext'
  | 'qplay'
  | 'qdel'
  | 'qmove' // открыть модальное окно
  | 'qmovem' // отправка модального окна
  // Окно «Все треки»
  | 'lpage' // :<страница>
  | 'lsel' // :<страница> (меню; значение — ID)
  | 'ladd' // :<ID>
  | 'lnext'
  | 'lplay'
  | 'laddall'
  | 'lsearch' // открыть модальное окно
  | 'lsearchm' // отправка модального окна
  | 'lclear' // сбросить поиск
  // Итог загрузки
  | 'uplay' // :<ID пачки>
  | 'uadd';

export function panelId(action: PanelAction, ...args: (string | number)[]): string {
  const id = [PANEL_PREFIX, action, ...args].join(':');
  if (id.length > 100) throw new Error(`custom_id длиннее 100 символов: ${id}`);
  return id;
}

export interface ParsedPanelId {
  action: string;
  args: string[];
}

export function parsePanelId(customId: string): ParsedPanelId | null {
  const [prefix, action, ...args] = customId.split(':');
  if (prefix !== PANEL_PREFIX || !action) return null;
  return { action, args };
}

/** Целое число из аргумента или undefined. */
export function intArg(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  return Number(value);
}

/** ID трека: 12 шестнадцатеричных символов. */
export function trackIdArg(value: string | undefined): string | undefined {
  return value !== undefined && /^[0-9a-f]{12}$/.test(value) ? value : undefined;
}
