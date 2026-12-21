import path from 'node:path';
import type { Track } from '../library/types.js';
import { UploadsManager } from '../library/uploads.js';

/** Трек для панели: путь не отдаётся целиком, только папка и имя файла для показа. */
export interface TrackDto {
  id: string;
  title: string;
  artist: string | null;
  durationSec: number | null;
  folder: string;
  file: string;
  editable: boolean;
}

export function trackDto(t: Track): TrackDto {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist ?? null,
    durationSec: t.durationSec ?? null,
    folder: path.posix.dirname(t.relPath) === '.' ? '' : path.posix.dirname(t.relPath),
    file: path.posix.basename(t.relPath),
    editable: UploadsManager.isEditable(t),
  };
}
