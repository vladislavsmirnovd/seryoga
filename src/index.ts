import { existsSync, statSync } from 'node:fs';
import { generateDependencyReport } from '@discordjs/voice';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { ConfigError, loadDotEnv, parseConfig } from './config.js';
import { logger } from './logger.js';

function main(): void {
  loadDotEnv();
  let config;
  try {
    config = parseConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
  logger.level = config.logLevel;

  logger.info({ report: generateDependencyReport() }, 'Голосовые зависимости');

  if (!existsSync(config.musicDir) || !statSync(config.musicDir).isDirectory()) {
    logger.warn({ musicDir: config.musicDir }, 'MUSIC_DIR не найдена или не является папкой');
  }

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  client.once(Events.ClientReady, (c) => {
    logger.info({ user: c.user.tag, guilds: c.guilds.cache.size }, 'Бот в сети');
  });
  client.on(Events.Error, (err) => logger.error({ err }, 'Ошибка клиента Discord'));

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Остановка');
    try {
      await client.destroy();
    } catch (err) {
      logger.error({ err }, 'Ошибка при остановке');
    }
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  client.login(config.token).catch((err: unknown) => {
    logger.fatal({ err }, 'Не удалось войти в Discord (проверьте DISCORD_TOKEN)');
    process.exit(1);
  });
}

main();
