import { randomBytes } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  type Attachment,
  type ChatInputCommandInteraction,
  type MessageActionRowComponentBuilder,
  type MessageContextMenuCommandInteraction,
} from 'discord.js';
import type { BotContext } from '../context.js';
import { escapeMd, trackLine, truncate } from '../format.js';
import { panelId } from '../panel/ids.js';
import { PANEL_COLOR } from '../panel/render.js';
import { isDj } from '../permissions.js';
import type { UploadOutcome } from './uploader.js';

type UploadInteraction =
  ChatInputCommandInteraction<'cached'> | MessageContextMenuCommandInteraction<'cached'>;

/** Загруженные пачки для кнопок «Играть сейчас» / «В очередь»: ID пачки → ID треков. */
const batches = new Map<string, { ids: string[]; expires: number }>();
const BATCH_TTL_MS = 60 * 60 * 1000;

export function takeBatch(batchId: string): string[] | undefined {
  const now = Date.now();
  for (const [id, b] of batches) if (b.expires < now) batches.delete(id);
  return batches.get(batchId)?.ids;
}

function saveBatch(ids: string[]): string {
  const id = randomBytes(6).toString('hex');
  batches.set(id, { ids, expires: Date.now() + BATCH_TTL_MS });
  return id;
}

export function isMp3Attachment(a: Attachment): boolean {
  return /\.mp3$/i.test(a.name) || a.contentType === 'audio/mpeg';
}

/** Проверяет права, загружает вложения и отвечает итогом с кнопками. */
export async function runUpload(
  ctx: BotContext,
  i: UploadInteraction,
  attachments: Attachment[],
): Promise<void> {
  if (!isDj(i.member, ctx.config)) {
    await i.reply({
      content: 'Загружать музыку могут только DJ и администраторы сервера.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (attachments.length === 0) {
    await i.reply({ content: 'Не нашёл MP3-файлов для загрузки.', flags: MessageFlags.Ephemeral });
    return;
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const results = await ctx.uploader.uploadAll(
    attachments.map((a) => ({ name: a.name, url: a.url, size: a.size })),
    async (n, total) => {
      if (total > 1) await i.editReply(`⏳ Загружаю ${n + 1} из ${total}…`).catch(() => {});
    },
  );
  ctx.log.info(
    {
      guildId: i.guildId,
      user: i.user.id,
      ok: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
    },
    'Загрузка через Discord',
  );
  await i.editReply({ content: '', ...renderUploadResult(results) });
}

export function renderUploadResult(results: UploadOutcome[]) {
  const ok = results.filter((r) => r.ok);
  const lines = results.map((r) =>
    r.ok ? `✅ ${trackLine(r.track, 70)}` : `❌ ${escapeMd(truncate(r.name, 60))} — ${r.reason}`,
  );
  const embed = new EmbedBuilder()
    .setColor(ok.length > 0 ? PANEL_COLOR : 0xed4245)
    .setTitle(
      ok.length === results.length
        ? ok.length === 1
          ? 'Трек загружен'
          : `Загружено треков: ${ok.length}`
        : `Загружено ${ok.length} из ${results.length}`,
    )
    .setDescription(lines.join('\n'));
  const components: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];
  if (ok.length > 0) {
    const batch = saveBatch(ok.map((r) => r.track.id));
    components.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(panelId('uplay', batch))
          .setEmoji('▶️')
          .setLabel('Играть сейчас')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(panelId('uadd', batch))
          .setEmoji('➕')
          .setLabel('В конец очереди')
          .setStyle(ButtonStyle.Secondary),
      ),
    );
  }
  return { embeds: [embed], components };
}
