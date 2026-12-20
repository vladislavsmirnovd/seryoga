import { pino } from 'pino';

/** JSON-логи в stdout. Токен вырезается на случай, если он случайно попадёт в объект лога. */
export const logger = pino({
  level: process.env.LOG_LEVEL?.trim() || 'info',
  base: { app: 'seryoga' },
  redact: {
    paths: ['token', '*.token', 'DISCORD_TOKEN', '*.DISCORD_TOKEN', 'config.token'],
    censor: '[скрыто]',
  },
});

export type Logger = typeof logger;
