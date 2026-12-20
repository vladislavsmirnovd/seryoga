import type { Client } from 'discord.js';
import type { Config } from './config.js';
import type { Library } from './library/library.js';
import type { Logger } from './logger.js';
import type { PlayerRegistry } from './player/registry.js';

export interface BotContext {
  config: Config;
  library: Library;
  players: PlayerRegistry;
  log: Logger;
  client: Client;
}
