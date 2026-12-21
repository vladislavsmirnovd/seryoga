import type { Library } from '../library/library.js';
import type { Logger } from '../logger.js';
import { GuildPlayer } from './guildPlayer.js';
import type { OpusCache } from './opusCache.js';

/** Один плеер на сервер, по guildId. */
export class PlayerRegistry {
  private readonly players = new Map<string, GuildPlayer>();

  constructor(
    private readonly library: Library,
    private readonly log: Logger,
    private readonly onCreate: (player: GuildPlayer) => void = () => {},
    private readonly cache?: OpusCache,
    private readonly bitrateKbps?: number,
  ) {}

  get(guildId: string): GuildPlayer | undefined {
    return this.players.get(guildId);
  }

  obtain(guildId: string): GuildPlayer {
    let player = this.players.get(guildId);
    if (!player) {
      player = new GuildPlayer(guildId, this.library, this.log, this.cache, this.bitrateKbps);
      this.players.set(guildId, player);
      this.onCreate(player);
    }
    return player;
  }

  all(): IterableIterator<GuildPlayer> {
    return this.players.values();
  }

  destroyAll(): void {
    for (const p of this.players.values()) p.destroy();
    this.players.clear();
  }
}
