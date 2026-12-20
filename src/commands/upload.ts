import type { Attachment } from 'discord.js';
import { runUpload } from '../upload/flow.js';
import type { Command } from './types.js';
import { command } from './helpers.js';

const FILE_OPTIONS = ['file', 'file2', 'file3', 'file4', 'file5'] as const;

const data = command('upload', 'Загрузить MP3 или ZIP с MP3 в библиотеку (DJ и администраторы)');
for (const [n, name] of FILE_OPTIONS.entries()) {
  data.addAttachmentOption((o) =>
    o
      .setName(name)
      .setDescription(n === 0 ? 'MP3 или ZIP-архив с MP3' : 'Ещё один MP3 или ZIP')
      .setRequired(n === 0),
  );
}

export const upload: Command = {
  data,
  async execute(ctx, i) {
    const files = FILE_OPTIONS.map((name) => i.options.getAttachment(name)).filter(
      (a): a is Attachment => a !== null,
    );
    await runUpload(ctx, i, files);
  },
};
