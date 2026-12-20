import type { RESTPostAPIChatInputApplicationCommandsJSONBody } from 'discord.js';
import { join } from './join.js';
import { leave } from './leave.js';
import { pause } from './pause.js';
import { play } from './play.js';
import { rescan } from './rescan.js';
import { resume } from './resume.js';
import { skip } from './skip.js';
import { stop } from './stop.js';
import { tracks } from './tracks.js';
import type { Command } from './types.js';

export const commands: Command[] = [join, leave, play, pause, resume, skip, stop, tracks, rescan];

export const commandMap = new Map(commands.map((c) => [c.data.name, c]));

/** Определения всех слэш-команд для регистрации в Discord. */
export const commandDefinitions: RESTPostAPIChatInputApplicationCommandsJSONBody[] = commands.map(
  (c) => c.data.toJSON(),
);
