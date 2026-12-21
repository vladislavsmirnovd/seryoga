import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GuildPlayer, PlayerStatus } from '../src/player/guildPlayer.js';
import { IdleWatcher } from '../src/player/idle.js';

function fakePlayer(state: { connected: boolean; status: PlayerStatus }) {
  const listeners: (() => void)[] = [];
  const player = {
    guildId: 'g',
    get isConnected() {
      return state.connected;
    },
    get status() {
      return state.status;
    },
    leave: vi.fn(() => {
      state.connected = false;
    }),
    on: (_: string, fn: () => void) => listeners.push(fn),
  };
  return { player: player as unknown as GuildPlayer, leave: player.leave };
}

describe('IdleWatcher', () => {
  let humans: number | undefined;
  const log = { info: vi.fn() };
  const watcher = () => new IdleWatcher({ humansInBotChannel: () => humans }, 300_000, log);

  beforeEach(() => {
    vi.useFakeTimers();
    humans = 2;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('выходит через таймаут, если в канале никого', () => {
    const { player, leave } = fakePlayer({ connected: true, status: 'playing' });
    const w = watcher();
    humans = 0;
    w.check(player);
    vi.advanceTimersByTime(299_000);
    expect(leave).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(leave).toHaveBeenCalledOnce();
  });

  it('кто-то вернулся — таймер отменяется', () => {
    const { player, leave } = fakePlayer({ connected: true, status: 'playing' });
    const w = watcher();
    humans = 0;
    w.check(player);
    vi.advanceTimersByTime(100_000);
    humans = 1;
    w.check(player);
    expect(w.isPending('g')).toBe(false);
    vi.advanceTimersByTime(300_000);
    expect(leave).not.toHaveBeenCalled();
  });

  it('очередь закончилась — выход через таймаут; снова заиграло — нет', () => {
    const state = { connected: true, status: 'stopped' as PlayerStatus };
    const { player, leave } = fakePlayer(state);
    const w = watcher();
    w.check(player);
    vi.advanceTimersByTime(200_000);
    state.status = 'playing';
    w.check(player);
    vi.advanceTimersByTime(300_000);
    expect(leave).not.toHaveBeenCalled();
    state.status = 'stopped';
    w.check(player);
    vi.advanceTimersByTime(300_000);
    expect(leave).toHaveBeenCalledOnce();
  });

  it('пауза с людьми в канале — не простой', () => {
    const { player, leave } = fakePlayer({ connected: true, status: 'paused' });
    const w = watcher();
    w.check(player);
    vi.advanceTimersByTime(1_000_000);
    expect(leave).not.toHaveBeenCalled();
  });

  it('бот не в канале — ничего не делает', () => {
    const { player, leave } = fakePlayer({ connected: false, status: 'stopped' });
    const w = watcher();
    w.check(player);
    vi.advanceTimersByTime(1_000_000);
    expect(leave).not.toHaveBeenCalled();
  });

  it('повторные проверки не сбрасывают таймер той же причины', () => {
    const { player, leave } = fakePlayer({ connected: true, status: 'stopped' });
    const w = watcher();
    w.check(player);
    vi.advanceTimersByTime(250_000);
    w.check(player);
    vi.advanceTimersByTime(50_000);
    expect(leave).toHaveBeenCalledOnce();
  });
});

describe('parseCpuStat', () => {
  it('читает счётчики лимита CPU из cgroup v2', async () => {
    const { parseCpuStat } = await import('../src/player/perfMonitor.js');
    const text = 'usage_usec 100\nnr_periods 201\nnr_throttled 86\nthrottled_usec 6207000\n';
    expect(parseCpuStat(text)).toEqual({ periods: 201, throttled: 86, throttledUsec: 6207000 });
    expect(parseCpuStat('usage_usec 100\n')).toBeNull();
  });
});
