import type { RESTPostAPIChatInputApplicationCommandsJSONBody } from 'discord.js';
import { clear } from './clear.js';
import { join } from './join.js';
import { move } from './move.js';
import { nowplaying } from './nowplaying.js';
import { playnext } from './playnext.js';
import { previous } from './previous.js';
import { queue } from './queue.js';
import { remove } from './remove.js';
import { repeat } from './repeat.js';
import { shuffle } from './shuffle.js';
import { leave } from './leave.js';
import { panel } from './panel.js';
import { pause } from './pause.js';
import { play } from './play.js';
import { rescan } from './rescan.js';
import { resume } from './resume.js';
import { skip } from './skip.js';
import { stop } from './stop.js';
import { tracks } from './tracks.js';
import type { Command } from './types.js';

export const commands: Command[] = [
  play,
  playnext,
  pause,
  resume,
  skip,
  previous,
  stop,
  repeat,
  shuffle,
  queue,
  move,
  remove,
  clear,
  nowplaying,
  tracks,
  panel,
  join,
  leave,
  rescan,
];

export const commandMap = new Map(commands.map((c) => [c.data.name, c]));

/** Определения всех слэш-команд для регистрации в Discord. */
export const commandDefinitions: RESTPostAPIChatInputApplicationCommandsJSONBody[] = commands.map(
  (c) => c.data.toJSON(),
);
