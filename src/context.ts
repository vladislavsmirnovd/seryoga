import type { Client } from 'discord.js';
import type { Config } from './config.js';
import type { Library } from './library/library.js';
import type { Logger } from './logger.js';
import type { PanelManager } from './panel/manager.js';
import type { PlayerRegistry } from './player/registry.js';
import type { PlaylistStore } from './playlists.js';
import type { Uploader } from './upload/uploader.js';

export interface BotContext {
  config: Config;
  library: Library;
  players: PlayerRegistry;
  panels: PanelManager;
  uploader: Uploader;
  playlists: PlaylistStore;
  log: Logger;
  client: Client;
}
