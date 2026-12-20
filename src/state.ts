import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { REPEAT_MODES, type RepeatMode } from './player/queue.js';

const panelSchema = z.object({ channelId: z.string(), messageId: z.string() });

const guildSchema = z.object({
  repeat: z.enum(REPEAT_MODES as [RepeatMode, ...RepeatMode[]]).optional(),
  panel: panelSchema.optional(),
});

const fileSchema = z.object({
  version: z.literal(1),
  guilds: z.record(z.string(), guildSchema),
});

export type GuildState = z.infer<typeof guildSchema>;
export type PanelRef = z.infer<typeof panelSchema>;

export interface StateLogger {
  warn(obj: object, msg: string): void;
}

/** Сохраняемое между перезапусками: режим повтора и ID панели по серверам. Очередь не хранится. */
export class StateStore {
  private guilds: Record<string, GuildState> = {};
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    readonly file: string,
    private readonly log: StateLogger,
    private readonly debounceMs = 500,
  ) {}

  static inDir(dataDir: string, log: StateLogger): StateStore {
    return new StateStore(path.join(dataDir, 'state.json'), log);
  }

  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.log.warn({ err, file: this.file }, 'Не удалось прочитать state.json');
      }
      return;
    }
    try {
      this.guilds = fileSchema.parse(JSON.parse(raw)).guilds;
    } catch (err) {
      this.log.warn({ err, file: this.file }, 'state.json повреждён — начинаю с чистого состояния');
      this.guilds = {};
    }
  }

  guild(guildId: string): Readonly<GuildState> {
    return this.guilds[guildId] ?? {};
  }

  guildIds(): string[] {
    return Object.keys(this.guilds);
  }

  update(guildId: string, patch: Partial<GuildState>): void {
    const next: GuildState = { ...this.guilds[guildId], ...patch };
    for (const key of Object.keys(next) as (keyof GuildState)[]) {
      if (next[key] === undefined) delete next[key];
    }
    this.guilds[guildId] = next;
    this.schedule();
  }

  /** Немедленно записывает несохранённые изменения (например, при остановке). */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      this.enqueueWrite();
    }
    await this.writing;
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.enqueueWrite();
    }, this.debounceMs);
    this.timer.unref();
  }

  private enqueueWrite(): void {
    const data = JSON.stringify({ version: 1, guilds: this.guilds }, null, 2);
    this.writing = this.writing.then(() => this.write(data));
  }

  /** Атомарная запись: временный файл + rename. */
  private async write(data: string): Promise<void> {
    try {
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, data, 'utf8');
      await rename(tmp, this.file);
    } catch (err) {
      this.log.warn({ err, file: this.file }, 'Не удалось сохранить state.json');
    }
  }
}
