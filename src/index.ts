import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { generateDependencyReport } from '@discordjs/voice';
import { Client, Events, GatewayIntentBits, Options } from 'discord.js';
import { ConfigError, loadDotEnv, parseConfig, type Config } from './config.js';
import type { BotContext } from './context.js';
import { handleInteraction } from './interactions.js';
import { inviteUrl } from './invite.js';
import { Library } from './library/library.js';
import { UploadsManager } from './library/uploads.js';
import { logger } from './logger.js';
import { PanelManager } from './panel/manager.js';
import { IdleWatcher } from './player/idle.js';
import { OpusCache } from './player/opusCache.js';
import { PerfMonitor } from './player/perfMonitor.js';
import { PlayerRegistry } from './player/registry.js';
import { PlaylistStore } from './playlists.js';
import { StateStore } from './state.js';
import { Uploader } from './upload/uploader.js';
import { DiscordOAuth, GuildAccessChecker } from './web/discordAuth.js';
import { GuildPlayerControl } from './web/playerControl.js';
import { createWebServer } from './web/server.js';
import { loadOrCreateSecret } from './web/session.js';

function loadConfigOrExit(): Config {
  loadDotEnv();
  try {
    return parseConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
}

async function main(): Promise<void> {
  const config = loadConfigOrExit();
  logger.level = config.logLevel;
  logger.info({ report: generateDependencyReport() }, 'Голосовые зависимости');

  if (!existsSync(config.musicDir) || !statSync(config.musicDir).isDirectory()) {
    logger.fatal({ musicDir: config.musicDir }, 'MUSIC_DIR не найдена или не является папкой');
    process.exit(1);
  }

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    // Экономия памяти: сообщения, реакции, эмодзи и прочее боту не нужны.
    makeCache: Options.cacheWithLimits({
      ...Options.DefaultMakeCacheSettings,
      MessageManager: 0,
      ReactionManager: 0,
      GuildEmojiManager: 0,
      GuildStickerManager: 0,
      GuildScheduledEventManager: 0,
      GuildInviteManager: 0,
      GuildBanManager: 0,
      PresenceManager: 0,
      StageInstanceManager: 0,
      ThreadManager: 0,
      ThreadMemberManager: 0,
      AutoModerationRuleManager: 0,
      ApplicationCommandManager: 0,
      BaseGuildEmojiManager: 0,
      EntitlementManager: 0,
    }),
  });
  const library = new Library(config.musicDir, logger);
  const state = StateStore.inDir(config.dataDir, logger);
  await state.load();
  const opusCache = new OpusCache(
    path.join(config.dataDir, 'cache', 'opus'),
    config.opusCacheBytes,
    logger,
    `${config.audioBitrateKbps}k`,
  );
  // Плееры создаются только по командам, когда panels уже инициализирована.
  const players = new PlayerRegistry(
    library,
    logger,
    (p) => {
      p.queue.repeat = state.guild(p.guildId).repeat ?? 'off';
      p.on('repeat', (mode) => state.update(p.guildId, { repeat: mode }));
      panels.attach(p);
      idle.attach(p);
    },
    opusCache,
    config.audioBitrateKbps,
  );
  const panels = new PanelManager(client, library, players, state, logger);
  const idle = new IdleWatcher(
    {
      humansInBotChannel: (guildId) => {
        const channel = client.guilds.cache.get(guildId)?.members.me?.voice.channel;
        return channel ? channel.members.filter((m) => !m.user.bot).size : undefined;
      },
    },
    config.idleTimeoutSec * 1000,
    logger,
  );
  const uploader = new Uploader({
    musicDir: config.musicDir,
    maxBytes: config.uploadMaxBytes,
    zipMaxBytes: config.uploadZipMaxBytes,
    library,
    log: logger,
  });
  const perf = new PerfMonitor(() => {
    const p = [...players.all()].find((x) => x.status === 'playing');
    return p
      ? { playing: true, trackSec: Math.round(p.elapsedMs / 1000), source: p.audioSource }
      : { playing: false };
  }, logger);
  perf.start();
  const playlists = PlaylistStore.inDir(config.dataDir, logger);
  await playlists.load();
  const ctx: BotContext = {
    config,
    library,
    players,
    panels,
    uploader,
    playlists,
    log: logger,
    client,
  };

  let web: Server | undefined;
  if (config.web) {
    const webConfig = config.web;
    // Удаление и переименование из панели: очереди и плейлисты подстраиваются.
    const uploads = new UploadsManager(library, {
      removed: async (ids) => {
        playlists.removeTrackIds(ids);
        await Promise.all([...players.all()].map((p) => p.onTracksRemoved(ids)));
      },
      renamed: (oldId, newId) => {
        playlists.renameTrackId(oldId, newId);
        for (const p of players.all()) p.onTrackRenamed(oldId, newId);
      },
    });
    web = await createWebServer({
      web: webConfig,
      secret: await loadOrCreateSecret(config.dataDir),
      oauth: new DiscordOAuth(config.clientId, webConfig),
      access: new GuildAccessChecker(client, webConfig.guildId, config.djRoleId, logger),
      library,
      uploader,
      uploads,
      playlists,
      player: new GuildPlayerControl(players, library, webConfig.guildId),
      log: logger,
      publicDir: fileURLToPath(new URL('../public/', import.meta.url)),
      maxBytes: config.uploadMaxBytes,
      zipMaxBytes: config.uploadZipMaxBytes,
    });
    web.on('error', (err) => logger.error({ err }, 'Веб-панель не запустилась'));
    web.listen(webConfig.port, webConfig.host, () =>
      logger.info(
        { url: webConfig.publicUrl, listen: `${webConfig.host}:${webConfig.port}` },
        'Веб-панель запущена',
      ),
    );
  }

  // Сканирование не блокирует вход в Discord и обработку команд.
  library
    .rescan()
    .then((r) => logger.info({ tracks: r.total, ms: r.durationMs }, 'Библиотека загружена'))
    .catch((err: unknown) => logger.error({ err }, 'Не удалось просканировать библиотеку'));

  client.once(Events.ClientReady, (c) => {
    logger.info(
      { user: c.user.tag, guilds: c.guilds.cache.size, invite: inviteUrl(config.clientId) },
      'Бот в сети',
    );
    void panels.restoreAll();
  });
  client.on(Events.InteractionCreate, (i) => void handleInteraction(ctx, i));
  // Кто-то зашёл или вышел из голосового канала — пересчитываем автовыход.
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const player = players.get(newState.guild.id);
    if (player && (oldState.channelId !== newState.channelId || newState.id === client.user?.id)) {
      idle.check(player);
    }
  });
  client.on(Events.Error, (err) => logger.error({ err }, 'Ошибка клиента Discord'));

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Остановка');
    // Если что-то зависнет, всё равно выходим: Docker/systemd ждут недолго.
    setTimeout(() => process.exit(1), 10_000).unref();
    try {
      idle.stopAll();
      perf.stop();
      web?.close();
      web?.closeAllConnections();
      await panels.shutdownAll();
      players.destroyAll();
      await Promise.all([state.flush(), playlists.flush()]);
      await client.destroy();
    } catch (err) {
      logger.error({ err }, 'Ошибка при остановке');
    }
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => logger.error({ err }, 'Необработанная ошибка'));

  client.login(config.token).catch((err: unknown) => {
    const code = (err as { code?: string }).code;
    const msg =
      code === 'TokenInvalid'
        ? 'Discord не принял DISCORD_TOKEN — проверьте токен в .env'
        : 'Нет соединения с Discord — проверьте сеть сервера (в некоторых странах Discord заблокирован)';
    logger.fatal({ err }, msg);
    process.exit(1);
  });
}

await main();
