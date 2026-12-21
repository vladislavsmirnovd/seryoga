import { readFile } from 'node:fs/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { Logger } from '../logger.js';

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

const CPU_STAT = '/sys/fs/cgroup/cpu.stat';
const INTERVAL_MS = 60_000;

/**
 * Пока играет музыка, раз в минуту пишет в лог нагрузку: CPU бота, задержки цикла событий
 * и сколько раз контейнер упирался в лимит CPU хостинга (тогда звук заикается).
 */
export class PerfMonitor {
  private timer: NodeJS.Timeout | null = null;
  private readonly loop = monitorEventLoopDelay({ resolution: 10 });
  private lastCpu = process.cpuUsage();
  private lastAt = Date.now();
  private lastThrottle: CpuThrottle | null = null;

  constructor(
    private readonly isPlaying: () => boolean,
    private readonly log: Logger,
  ) {}

  start(): void {
    this.loop.enable();
    void this.readThrottle().then((t) => (this.lastThrottle = t));
    this.timer = setInterval(() => void this.tick(), INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.loop.disable();
  }

  private async readThrottle(): Promise<CpuThrottle | null> {
    try {
      return parseCpuStat(await readFile(CPU_STAT, 'utf8'));
    } catch {
      return null;
    }
  }

  private async tick(): Promise<void> {
    const now = Date.now();
    const cpu = process.cpuUsage(this.lastCpu);
    const throttle = await this.readThrottle();
    const elapsedMs = now - this.lastAt;
    const stats = {
      cpuPct: Math.round(((cpu.user + cpu.system) / 1000 / elapsedMs) * 1000) / 10,
      loopDelayP99Ms: Math.round(this.loop.percentile(99) / 1e6),
      loopDelayMaxMs: Math.round(this.loop.max / 1e6),
      ...(throttle && this.lastThrottle
        ? {
            throttledPeriods: throttle.throttled - this.lastThrottle.throttled,
            periods: throttle.periods - this.lastThrottle.periods,
            throttledMs: Math.round(
              (throttle.throttledUsec - this.lastThrottle.throttledUsec) / 1000,
            ),
          }
        : {}),
    };
    if (this.isPlaying()) {
      // Звук идёт пакетами по 20 мс: задержка больше ~60 мс уже слышна.
      const bad =
        stats.loopDelayMaxMs > 60 ||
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
    this.loop.reset();
  }
}
