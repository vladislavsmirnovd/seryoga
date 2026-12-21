import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const snowflake = z
  .string({ error: 'обязательна' })
  .regex(/^\d{17,20}$/, 'должен быть числовым ID Discord (17–20 цифр)');

/** Пустая строка из .env считается незаданной переменной. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema);

const logLevels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const schema = z.object({
  DISCORD_TOKEN: z.string({ error: 'обязательна' }).trim().min(1, 'обязательна'),
  DISCORD_CLIENT_ID: snowflake,
  GUILD_ID: optional(snowflake.optional()),
  MUSIC_DIR: z.string({ error: 'обязательна' }).trim().min(1, 'обязательна'),
  DJ_ROLE_ID: optional(snowflake.optional()),
  IDLE_TIMEOUT_SEC: optional(z.coerce.number().int().min(10).max(86_400).default(300)),
  DATA_DIR: optional(z.string().default('./data')),
  LOG_LEVEL: optional(z.enum(logLevels).default('info')),
  UPLOAD_MAX_MB: optional(z.coerce.number().int().min(1).max(500).default(50)),
  UPLOAD_ZIP_MAX_MB: optional(z.coerce.number().int().min(1).max(5000).default(500)),
  AUDIO_BITRATE_KBPS: optional(z.coerce.number().int().min(32).max(384).default(128)),
  OPUS_CACHE_MB: optional(z.coerce.number().int().min(0).max(100_000).default(1024)),
  DISCORD_CLIENT_SECRET: optional(z.string().trim().min(1).optional()),
  WEB_PUBLIC_URL: optional(
    z
      .url({ protocol: /^https?$/, error: 'нужен адрес вида https://имя.duckdns.org' })
      .transform((u) => u.replace(/\/+$/, ''))
      .optional(),
  ),
  WEB_PORT: optional(z.coerce.number().int().min(1).max(65_535).default(8080)),
  WEB_HOST: optional(z.string().trim().default('127.0.0.1')),
  WEB_GUILD_ID: optional(snowflake.optional()),
});

export interface WebConfig {
  /** Адрес панели снаружи, без слэша в конце (для OAuth и проверки Origin). */
  publicUrl: string;
  port: number;
  host: string;
  clientSecret: string;
  /** Сервер Discord, по участникам которого проверяется доступ к панели. */
  guildId: string;
}

export interface Config {
  token: string;
  clientId: string;
  guildId: string | undefined;
  musicDir: string;
  djRoleId: string | undefined;
  idleTimeoutSec: number;
  dataDir: string;
  logLevel: (typeof logLevels)[number];
  /** Максимальный размер загружаемого через Discord MP3, в байтах. */
  uploadMaxBytes: number;
  /** Максимальный размер ZIP-архива и суммы распакованных MP3, в байтах. */
  uploadZipMaxBytes: number;
  /** Битрейт Opus, кбит/с. */
  audioBitrateKbps: number;
  /** Лимит кэша закодированного звука в байтах; 0 — кэш выключен. */
  opusCacheBytes: number;
  /** Веб-панель; undefined — выключена. */
  web: WebConfig | undefined;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** Только то, что нужно для регистрации слэш-команд. */
export type CommandDeployConfig = Pick<Config, 'token' | 'clientId' | 'guildId'>;

function formatIssues(error: z.ZodError): string {
  return error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
}

export function parseConfig(env: NodeJS.ProcessEnv): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(
      `Неверная конфигурация (.env):\n${formatIssues(result.error)}\nСм. .env.example.`,
    );
  }
  const e = result.data;
  let web: WebConfig | undefined;
  if (e.WEB_PUBLIC_URL || e.DISCORD_CLIENT_SECRET) {
    const problems: string[] = [];
    if (!e.WEB_PUBLIC_URL) problems.push('  - WEB_PUBLIC_URL: обязательна для веб-панели');
    if (!e.DISCORD_CLIENT_SECRET) {
      problems.push('  - DISCORD_CLIENT_SECRET: обязательна для веб-панели');
    }
    const guildId = e.WEB_GUILD_ID ?? e.GUILD_ID;
    if (!guildId) problems.push('  - WEB_GUILD_ID (или GUILD_ID): обязательна для веб-панели');
    if (problems.length > 0) {
      throw new ConfigError(
        `Неверная конфигурация (.env):\n${problems.join('\n')}\nЧтобы выключить панель, оставьте WEB_PUBLIC_URL и DISCORD_CLIENT_SECRET пустыми.`,
      );
    }
    web = {
      publicUrl: e.WEB_PUBLIC_URL!,
      port: e.WEB_PORT,
      host: e.WEB_HOST,
      clientSecret: e.DISCORD_CLIENT_SECRET!,
      guildId: guildId!,
    };
  }
  return {
    token: e.DISCORD_TOKEN,
    clientId: e.DISCORD_CLIENT_ID,
    guildId: e.GUILD_ID,
    musicDir: path.resolve(e.MUSIC_DIR),
    djRoleId: e.DJ_ROLE_ID,
    idleTimeoutSec: e.IDLE_TIMEOUT_SEC,
    dataDir: path.resolve(e.DATA_DIR),
    logLevel: e.LOG_LEVEL,
    uploadMaxBytes: e.UPLOAD_MAX_MB * 1024 * 1024,
    uploadZipMaxBytes: e.UPLOAD_ZIP_MAX_MB * 1024 * 1024,
    audioBitrateKbps: e.AUDIO_BITRATE_KBPS,
    opusCacheBytes: e.OPUS_CACHE_MB * 1024 * 1024,
    web,
  };
}

export function parseDeployConfig(env: NodeJS.ProcessEnv): CommandDeployConfig {
  const result = schema
    .pick({ DISCORD_TOKEN: true, DISCORD_CLIENT_ID: true, GUILD_ID: true })
    .safeParse(env);
  if (!result.success) {
    throw new ConfigError(`Неверная конфигурация (.env):\n${formatIssues(result.error)}`);
  }
  return {
    token: result.data.DISCORD_TOKEN,
    clientId: result.data.DISCORD_CLIENT_ID,
    guildId: result.data.GUILD_ID,
  };
}

/** Подхватывает .env из текущей папки, если он есть (в Docker переменные приходят через env_file). */
export function loadDotEnv(file = '.env'): void {
  if (existsSync(file)) process.loadEnvFile(file);
}
