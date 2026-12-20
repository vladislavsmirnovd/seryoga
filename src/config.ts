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
});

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
