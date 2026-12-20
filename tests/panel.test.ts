import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { APIButtonComponentWithCustomId, APIStringSelectComponent } from 'discord.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Library } from '../src/library/library.js';
import { logger } from '../src/logger.js';
import { intArg, panelId, parsePanelId, trackIdArg } from '../src/panel/ids.js';
import { renderPanel, type PanelMessage } from '../src/panel/render.js';
import { libraryTitle, queryFromTitle, renderLibraryView } from '../src/panel/views/libraryView.js';
import { renderQueueView } from '../src/panel/views/queueView.js';
import { GuildPlayer } from '../src/player/guildPlayer.js';

logger.level = 'silent';
let base: string;
let library: Library;

beforeAll(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'seryoga-panel-'));
  await mkdir(base, { recursive: true });
  for (let n = 1; n <= 40; n++) {
    await writeFile(path.join(base, `${String(n).padStart(2, '0')} Песня ${n}.mp3`), 'x');
  }
  library = new Library(base, logger);
  await library.rescan();
});
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

function player(ids: string[], current: number, repeat: 'off' | 'track' | 'queue' = 'off') {
  const p = new GuildPlayer('g', library, logger);
  p.queue.tracks = ids;
  p.queue.current = current;
  p.queue.repeat = repeat;
  return p;
}

type Json = ReturnType<PanelMessage['components'][number]['toJSON']>;
function buttons(msg: PanelMessage): APIButtonComponentWithCustomId[] {
  return msg.components
    .flatMap((r) => (r.toJSON() as Json).components)
    .filter((c): c is APIButtonComponentWithCustomId => c.type === 2);
}
function button(msg: PanelMessage, action: string) {
  return buttons(msg).find((b) => b.custom_id.split(':')[1] === action);
}
function checkLimits(msg: PanelMessage) {
  expect(msg.components.length).toBeLessThanOrEqual(5);
  const ids: string[] = [];
  for (const row of msg.components) {
    const json = row.toJSON() as Json;
    expect(json.components.length).toBeLessThanOrEqual(5);
    for (const c of json.components) {
      if ('custom_id' in c) {
        expect(c.custom_id.length).toBeLessThanOrEqual(100);
        expect(c.custom_id.startsWith('panel:')).toBe(true);
        ids.push(c.custom_id);
      }
      if (c.type === 3)
        expect((c as APIStringSelectComponent).options.length).toBeLessThanOrEqual(25);
    }
  }
  expect(new Set(ids).size).toBe(ids.length); // custom_id уникальны в сообщении
}

describe('custom_id', () => {
  it('строится и разбирается по схеме panel:<действие>[:<аргумент>]', () => {
    const id = panelId('qup', 5, 'abcdef012345');
    expect(id).toBe('panel:qup:5:abcdef012345');
    expect(parsePanelId(id)).toEqual({ action: 'qup', args: ['5', 'abcdef012345'] });
    expect(parsePanelId('other:x')).toBeNull();
  });

  it('проверяет аргументы', () => {
    expect(intArg('12')).toBe(12);
    expect(intArg('-1')).toBeUndefined();
    expect(intArg('../x')).toBeUndefined();
    expect(trackIdArg('abcdef012345')).toBe('abcdef012345');
    expect(trackIdArg('/etc/passwd')).toBeUndefined();
  });
});

describe('Главная панель', () => {
  const ids = () => library.all().map((t) => t.id);

  it('без плеера: кнопки управления отключены, «Играть» доступна', () => {
    const msg = renderPanel(undefined, library);
    checkLimits(msg);
    expect(button(msg, 'prev')?.disabled).toBe(true);
    expect(button(msg, 'next')?.disabled).toBe(true);
    expect(button(msg, 'stop')?.disabled).toBe(true);
    expect(button(msg, 'toggle')?.label).toBe('Играть');
    expect(button(msg, 'toggle')?.disabled).toBe(false);
  });

  it('с очередью: показывает позицию и следующие 5 треков', () => {
    const p = player(ids().slice(0, 10), 4, 'queue');
    const msg = renderPanel(p, library);
    checkLimits(msg);
    const embed = msg.embeds[0]!.toJSON();
    expect(embed.fields?.find((f) => f.name === 'В очереди')?.value).toBe('5 из 10');
    expect(embed.fields?.find((f) => f.name === 'Дальше')?.value.split('\n')).toHaveLength(5);
    expect(button(msg, 'repeat')?.label).toBe('Повтор: очередь');
    expect(button(msg, 'next')?.disabled).toBe(false);
  });

  it('«Перемешать» отключена, если перемешивать нечего', () => {
    const p = player(ids().slice(0, 2), 0);
    expect(button(renderPanel(p, library), 'shuffle')?.disabled).toBe(true);
  });

  it('офлайн: всё отключено', () => {
    const p = player(ids().slice(0, 5), 0);
    const msg = renderPanel(p, library, { offline: true });
    expect(buttons(msg).every((b) => b.disabled)).toBe(true);
    expect(msg.embeds[0]!.toJSON().title).toContain('офлайн');
  });

  it('уведомление и последнее действие видны', () => {
    const p = player(ids().slice(0, 5), 0);
    p.lastActor = 'Вася';
    const embed = renderPanel(p, library, { notice: 'Пропущен трек' }).embeds[0]!.toJSON();
    expect(embed.footer?.text).toContain('Вася');
    expect(embed.fields?.some((f) => f.value === 'Пропущен трек')).toBe(true);
  });
});

describe('Окно «Очередь»', () => {
  it('по 10 позиций, открывается на странице текущего трека', () => {
    const all = library.all().map((t) => t.id);
    const p = player(all, 24);
    const msg = renderQueueView(p, library);
    checkLimits(msg);
    expect(msg.embeds[0]!.toJSON().footer?.text).toContain('стр. 3 из 4');
  });

  it('выбранный трек: кнопки действий, «Выше» отключена на первой позиции', () => {
    const all = library.all().map((t) => t.id);
    const p = player(all.slice(0, 5), 2);
    const msg = renderQueueView(p, library, 1, { pos: 1, id: all[0]! });
    checkLimits(msg);
    expect(button(msg, 'qup')?.disabled).toBe(true);
    expect(button(msg, 'qdown')?.disabled).toBe(false);
    expect(button(msg, 'qplay')?.disabled).toBe(false);
  });

  it('устаревший выбор игнорируется', () => {
    const all = library.all().map((t) => t.id);
    const p = player(all.slice(0, 5), 0);
    const msg = renderQueueView(p, library, 1, { pos: 2, id: all[4]! });
    expect(button(msg, 'qup')).toBeUndefined();
  });
});

describe('Окно «Все треки»', () => {
  it('запрос сохраняется в заголовке и читается обратно', () => {
    expect(queryFromTitle(libraryTitle('песня 1'))).toBe('песня 1');
    expect(queryFromTitle(libraryTitle(''))).toBe('');
  });

  it('постранично по 15, с поиском и выбором', () => {
    const msg = renderLibraryView(library, '', 3);
    checkLimits(msg);
    expect(msg.embeds[0]!.toJSON().footer?.text).toBe('Страница 3 из 3 · треков: 40');
    const sel = library.search('песня 7')[0]!;
    const withSel = renderLibraryView(library, 'песня 7', 1, sel.id);
    checkLimits(withSel);
    expect(button(withSel, 'lplay')?.custom_id).toBe(`panel:lplay:${sel.id}`);
    expect(button(withSel, 'lclear')).toBeDefined();
  });
});
