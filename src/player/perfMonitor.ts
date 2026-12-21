import { readFile } from 'node:fs/promises';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { Logger } from '../logger.js';
import type { AudioSource } from './guildPlayer.js';

export interface CpuThrottle {
  periods: number;
  throttled: number;
  throttledUsec: number;
}

/** Разбирает cpu.stat cgroup v2. null — если лимита CPU нет или файл недоступен. */
export function parseCpuStat(text: string): CpuThrottle | null {
  const get = (key: string) => {
    const m = new RegExp(`^${key} (\\d+)$`, 'm').exec(text);
    return m ? Number(m[1]) : undefined;
  };
  const periods = get('nr_periods');
  const throttled = get('nr_throttled');
  const throttledUsec = get('throttled_usec');
  if (periods === undefined || throttled === undefined || throttledUsec === undefined) return null;
  return { periods, throttled, throttledUsec };
}

export interface CpuTimes {
  total: number;
  steal: number;
}

/** Строка «cpu» из /proc/stat: всё время и steal (время, отданное хостом соседям). */
export function parseProcStat(text: string): CpuTimes | null {
  const line = text.split('\n').find((l) => l.startsWith('cpu '));
  if (!line) return null;
  const v = line.trim().split(/\s+/).slice(1, 9).map(Number);
  if (v.length < 8 || v.some((x) => !Number.isFinite(x))) return null;
  return { total: v.reduce((a, b) => a + b, 0), steal: v[7]! };
}

export interface PlaybackInfo {
  playing: boolean;
  /** Сколько секунд трека уже сыграно. */
  trackSec?: number;
  source?: AudioSource | undefined;
}

const MINUTE_MS = 60_000;
const STALL_CHECK_MS = 100;
/** Пауза цикла событий, которую записываем отдельно: звук идёт пакетами по 20 мс. */
const STALL_LOG_MS = 100;
const MAX_STALL_LOGS_PER_MINUTE = 20;

async function readOrNull(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Пока играет музыка:
 * - каждая пауза бота дольше 100 мс пишется в лог (когда, на какой секунде трека, откуда звук);
 * - раз в минуту — сводка: CPU бота, задержки цикла событий, упоры в лимит CPU хостинга
 *   (cgroup) и steal — время, которое хост отдал соседям.
 */
export class PerfMonitor {
  private minuteTimer: NodeJS.Timeout | null = null;
  private stallTimer: NodeJS.Timeout | null = null;
  private readonly loop = monitorEventLoopDelay({ resolution: 20 });
  private lastCpu = process.cpuUsage();
  private lastAt = Date.now();
  private lastThrottle: CpuThrottle | null = null;
  private lastTimes: CpuTimes | null = null;
  private lastTick = performance.now();
  private stalls = 0;
  private stallLogs = 0;

  constructor(
    private readonly playback: () => PlaybackInfo,
    private readonly log: Logger,
  ) {}

  start(): void {
    this.loop.enable();
    void this.snapshot().then(([t, c]) => {
      this.lastThrottle = t;
      this.lastTimes = c;
    });
    this.minuteTimer = setInterval(() => void this.minute(), MINUTE_MS);
    this.minuteTimer.unref();
    this.lastTick = performance.now();
    this.stallTimer = setInterval(() => this.checkStall(), STALL_CHECK_MS);
    this.stallTimer.unref();
  }

  stop(): void {
    if (this.minuteTimer) clearInterval(this.minuteTimer);
    if (this.stallTimer) clearInterval(this.stallTimer);
    this.loop.disable();
  }

  private async snapshot(): Promise<[CpuThrottle | null, CpuTimes | null]> {
    const [cg, ps] = await Promise.all([
      readOrNull('/sys/fs/cgroup/cpu.stat'),
      readOrNull('/proc/stat'),
    ]);
    return [cg ? parseCpuStat(cg) : null, ps ? parseProcStat(ps) : null];
  }

  private checkStall(): void {
    const now = performance.now();
    const lag = now - this.lastTick - STALL_CHECK_MS;
    this.lastTick = now;
    if (lag < STALL_LOG_MS) return;
    const info = this.playback();
    if (!info.playing) return;
    this.stalls += 1;
    if (this.stallLogs >= MAX_STALL_LOGS_PER_MINUTE) return;
    this.stallLogs += 1;
    this.log.warn(
      {
        pauseMs: Math.round(lag),
        trackSec: info.trackSec,
        source: info.source,
        trackStart: (info.trackSec ?? 99) < 5,
      },
      'Пауза бота во время музыки',
    );
  }

  private async minute(): Promise<void> {
    const now = Date.now();
    const cpu = process.cpuUsage(this.lastCpu);
    const [throttle, times] = await this.snapshot();
    const elapsedMs = now - this.lastAt;
    const stats = {
      cpuPct: Math.round(((cpu.user + cpu.system) / 1000 / elapsedMs) * 1000) / 10,
      loopDelayP99Ms: Math.round(this.loop.percentile(99) / 1e6),
      loopDelayMaxMs: Math.round(this.loop.max / 1e6),
      stalls: this.stalls,
      ...(throttle && this.lastThrottle
        ? {
            throttledPeriods: throttle.throttled - this.lastThrottle.throttled,
            periods: throttle.periods - this.lastThrottle.periods,
            throttledMs: Math.round(
              (throttle.throttledUsec - this.lastThrottle.throttledUsec) / 1000,
            ),
          }
        : {}),
      ...(times && this.lastTimes && times.total > this.lastTimes.total
        ? {
            stealPct: Math.round(
              ((times.steal - this.lastTimes.steal) / (times.total - this.lastTimes.total)) * 100,
            ),
          }
        : {}),
    };
    const info = this.playback();
    if (info.playing || this.stalls > 0) {
      const bad =
        stats.loopDelayMaxMs > 60 ||
        stats.stalls > 0 ||
        (stats.throttledPeriods ?? 0) > (stats.periods ?? Infinity) / 10;
      if (bad) {
        this.log.warn(stats, 'Не хватает CPU во время воспроизведения — возможны заикания звука');
      } else {
        this.log.info(stats, 'Нагрузка во время воспроизведения');
      }
    }
    this.lastCpu = process.cpuUsage();
    this.lastAt = now;
    this.lastThrottle = throttle;
    this.lastTimes = times;
    this.stalls = 0;
    this.stallLogs = 0;
    this.loop.reset();
  }
}
