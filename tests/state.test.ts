import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StateStore } from '../src/state.js';

const log = { warn: () => {} };
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'seryoga-state-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('StateStore', () => {
  it('без файла начинает с пустого состояния', async () => {
    const s = StateStore.inDir(path.join(dir, 'nested'), log);
    await s.load();
    expect(s.guild('1')).toEqual({});
  });

  it('сохраняет и читает режим повтора и панель', async () => {
    const a = StateStore.inDir(path.join(dir, 'data'), log);
    await a.load();
    a.update('1', { repeat: 'queue' });
    a.update('1', { panel: { channelId: 'c', messageId: 'm' } });
    await a.flush();
    const b = StateStore.inDir(path.join(dir, 'data'), log);
    await b.load();
    expect(b.guild('1')).toEqual({ repeat: 'queue', panel: { channelId: 'c', messageId: 'm' } });
    expect(b.guildIds()).toEqual(['1']);
  });

  it('undefined удаляет поле', async () => {
    const s = StateStore.inDir(dir, log);
    s.update('1', { repeat: 'track', panel: { channelId: 'c', messageId: 'm' } });
    s.update('1', { panel: undefined });
    await s.flush();
    const raw = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8')) as unknown;
    expect(raw).toEqual({ version: 1, guilds: { '1': { repeat: 'track' } } });
  });

  it('повреждённый файл не роняет бота', async () => {
    await writeFile(path.join(dir, 'state.json'), '{не json');
    const s = StateStore.inDir(dir, log);
    await s.load();
    expect(s.guild('1')).toEqual({});
  });

  it('неизвестный режим повтора отбрасывает файл целиком', async () => {
    await writeFile(
      path.join(dir, 'state.json'),
      JSON.stringify({ version: 1, guilds: { '1': { repeat: 'всегда' } } }),
    );
    const s = StateStore.inDir(dir, log);
    await s.load();
    expect(s.guild('1')).toEqual({});
  });
});
