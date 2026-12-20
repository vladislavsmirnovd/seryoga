import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { ensureConnected } from '../commands/helpers.js';
import type { BotContext } from '../context.js';
import { trackLabel } from '../format.js';
import type { GuildPlayer } from '../player/guildPlayer.js';
import { REPEAT_MODES } from '../player/queue.js';
import { takeBatch } from '../upload/flow.js';
import { controlDenial } from '../permissions.js';
import { intArg, panelId, parsePanelId, trackIdArg } from './ids.js';
import { queryFromTitle, renderLibraryView } from './views/libraryView.js';
import { pageOfPosition, renderQueueView, selectionValid } from './views/queueView.js';

type PanelInteraction =
  | ButtonInteraction<'cached'>
  | StringSelectMenuInteraction<'cached'>
  | ModalSubmitInteraction<'cached'>;

const MSG_NOT_CONNECTED = 'Бот не в голосовом канале. Нажмите «Играть» или используйте /play.';
const MSG_QUEUE_CHANGED = 'Очередь изменилась — выберите трек заново.';

/** Эфемерный ответ, учитывающий, подтверждено ли уже нажатие. */
async function tell(i: PanelInteraction, content: string): Promise<void> {
  if (i.deferred || i.replied) await i.followUp({ content, flags: MessageFlags.Ephemeral });
  else await i.reply({ content, flags: MessageFlags.Ephemeral });
}

/** Проверка прав на управление; при отказе отвечает и возвращает false. */
async function allowed(ctx: BotContext, i: PanelInteraction): Promise<boolean> {
  const denial = controlDenial(i.member, ctx.config);
  if (denial) {
    await tell(i, denial);
    return false;
  }
  return true;
}

/** Плеер, подключённый к голосу, с отметкой «кто нажал»; иначе отвечает и возвращает null. */
async function activePlayer(ctx: BotContext, i: PanelInteraction): Promise<GuildPlayer | null> {
  if (!(await allowed(ctx, i))) return null;
  const player = ctx.players.get(i.guildId);
  if (!player?.isConnected) {
    await tell(i, MSG_NOT_CONNECTED);
    return null;
  }
  player.lastActor = i.member.displayName;
  return player;
}

export async function handlePanelInteraction(ctx: BotContext, i: PanelInteraction): Promise<void> {
  const parsed = parsePanelId(i.customId);
  if (!parsed) return;
  const { action, args } = parsed;
  switch (action) {
    case 'prev':
    case 'toggle':
    case 'next':
    case 'stop':
    case 'repeat':
    case 'shuffle':
      return mainButton(ctx, i, action);
    case 'queue': {
      const player = ctx.players.obtain(i.guildId);
      await i.reply({
        ...renderQueueView(player, ctx.library),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    case 'tracks':
      await i.reply({ ...renderLibraryView(ctx.library, ''), flags: MessageFlags.Ephemeral });
      return;
    case 'qpage':
    case 'qsel':
    case 'qup':
    case 'qdown':
    case 'qnext':
    case 'qplay':
    case 'qdel':
    case 'qmove':
    case 'qmovem':
      return queueAction(ctx, i, action, args);
    case 'lpage':
    case 'lsel':
    case 'ladd':
    case 'lnext':
    case 'lplay':
    case 'laddall':
    case 'lsearch':
    case 'lsearchm':
    case 'lclear':
      return libraryAction(ctx, i, action, args);
    case 'uplay':
    case 'uadd':
      return uploadAction(ctx, i, action, args);
    default:
      await tell(i, 'Эта кнопка устарела. Откройте панель заново: /panel.');
  }
}

// --- Главная панель ---

async function mainButton(ctx: BotContext, i: PanelInteraction, action: string): Promise<void> {
  if (action === 'repeat') {
    if (!(await allowed(ctx, i))) return;
    await i.deferUpdate();
    const player = ctx.players.obtain(i.guildId);
    player.lastActor = i.member.displayName;
    const next = REPEAT_MODES[(REPEAT_MODES.indexOf(player.repeat) + 1) % REPEAT_MODES.length]!;
    player.setRepeat(next);
    return;
  }

  if (action === 'toggle') {
    const existing = ctx.players.get(i.guildId);
    if (existing?.isConnected && existing.status !== 'stopped') {
      const player = await activePlayer(ctx, i);
      if (!player) return;
      await i.deferUpdate();
      if (player.status === 'paused') player.resume();
      else await player.pause();
      return;
    }
    // Ничего не играет: «Играть» включает всю библиотеку и при необходимости заходит в канал.
    await i.deferUpdate();
    if (ctx.library.size === 0) {
      await tell(i, 'В библиотеке нет треков.');
      return;
    }
    const result = await ensureConnected(ctx, i.member, null);
    if (typeof result === 'string') {
      await tell(i, result);
      return;
    }
    await result.playList(ctx.library.all().map((t) => t.id));
    return;
  }

  const player = await activePlayer(ctx, i);
  if (!player) return;
  await i.deferUpdate();
  switch (action) {
    case 'prev':
      await player.previous();
      break;
    case 'next':
      await player.skip();
      break;
    case 'stop':
      player.stop();
      break;
    case 'shuffle':
      player.shuffle();
      break;
  }
}

// --- Окно «Очередь» ---

function moveModal(pos: number | undefined): ModalBuilder {
  const from = new TextInputBuilder()
    .setCustomId('from')
    .setLabel('С позиции')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(6);
  if (pos) from.setValue(String(pos));
  const to = new TextInputBuilder()
    .setCustomId('to')
    .setLabel('На позицию')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(6);
  return new ModalBuilder()
    .setCustomId(panelId('qmovem'))
    .setTitle('Переместить трек')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(from),
      new ActionRowBuilder<TextInputBuilder>().addComponents(to),
    );
}

async function queueAction(
  ctx: BotContext,
  i: PanelInteraction,
  action: string,
  args: string[],
): Promise<void> {
  const player = ctx.players.obtain(i.guildId);

  if (action === 'qmove') {
    if (!i.isButton()) return;
    await i.showModal(moveModal(intArg(args[0]) || undefined));
    return;
  }

  if (action === 'qpage') {
    await i.deferUpdate();
    await i.editReply(renderQueueView(player, ctx.library, intArg(args[0])));
    return;
  }

  if (action === 'qsel') {
    if (!i.isStringSelectMenu()) return;
    const [posText, id] = (i.values[0] ?? '').split(':');
    const pos = intArg(posText);
    await i.deferUpdate();
    const sel = pos && trackIdArg(id) ? { pos, id: id! } : undefined;
    const notice = sel && !selectionValid(player, sel) ? MSG_QUEUE_CHANGED : undefined;
    await i.editReply(renderQueueView(player, ctx.library, intArg(args[0]), sel, notice));
    return;
  }

  if (action === 'qmovem') {
    if (!i.isModalSubmit()) return;
    const from = intArg(i.fields.getTextInputValue('from').trim());
    const to = intArg(i.fields.getTextInputValue('to').trim());
    if (!(await activePlayer(ctx, i))) return;
    const len = player.queue.length;
    if (!from || !to || from > len || to > len) {
      await tell(i, `Неверная позиция. В очереди ${len} треков.`);
      return;
    }
    const id = player.queue.tracks[from - 1]!;
    player.move(from - 1, to - 1);
    const t = ctx.library.get(id);
    const notice = `↕️ ${t ? trackLabel(t) : id}: ${from} → ${to}`;
    if (i.isFromMessage()) {
      await i.deferUpdate();
      await i.editReply(renderQueueView(player, ctx.library, undefined, { pos: to, id }, notice));
    } else {
      await tell(i, notice);
    }
    return;
  }

  // Действия с выбранным треком: аргументы — позиция и ID.
  const pos = intArg(args[0]);
  const id = trackIdArg(args[1]);
  if (!pos || !id) return;
  if (!(await activePlayer(ctx, i))) return;
  await i.deferUpdate();
  if (!selectionValid(player, { pos, id })) {
    await i.editReply(
      renderQueueView(player, ctx.library, pageOfPosition(pos), undefined, MSG_QUEUE_CHANGED),
    );
    return;
  }
  const index = pos - 1;
  const t = ctx.library.get(id);
  const label = t ? trackLabel(t) : id;
  let newPos: number | undefined = pos;
  let notice: string;
  switch (action) {
    case 'qup':
      player.move(index, index - 1);
      newPos = pos - 1;
      notice = `⬆️ ${label}`;
      break;
    case 'qdown':
      player.move(index, index + 1);
      newPos = pos + 1;
      notice = `⬇️ ${label}`;
      break;
    case 'qnext': {
      const to = player.moveToNext(index);
      newPos = to >= 0 ? to + 1 : pos;
      notice = `⏭️ Следующим: ${label}`;
      break;
    }
    case 'qplay':
      await player.playIndex(index);
      notice = `▶️ Играет: ${label}`;
      break;
    case 'qdel':
      await player.remove(index);
      newPos = undefined;
      notice = `🗑️ Удалён: ${label}`;
      break;
    default:
      return;
  }
  const sel = newPos ? { pos: newPos, id } : undefined;
  await i.editReply(
    renderQueueView(player, ctx.library, sel ? undefined : pageOfPosition(pos), sel, notice),
  );
}

// --- Окно «Все треки» ---

function searchModal(query: string): ModalBuilder {
  const input = new TextInputBuilder()
    .setCustomId('query')
    .setLabel('Название, исполнитель или имя файла')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(100);
  if (query) input.setValue(query);
  return new ModalBuilder()
    .setCustomId(panelId('lsearchm'))
    .setTitle('Поиск трека')
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
}

async function libraryAction(
  ctx: BotContext,
  i: PanelInteraction,
  action: string,
  args: string[],
): Promise<void> {
  const query = i.message ? queryFromTitle(i.message.embeds[0]?.title) : '';

  switch (action) {
    case 'lsearch':
      if (i.isButton()) await i.showModal(searchModal(query));
      return;
    case 'lsearchm': {
      if (!i.isModalSubmit()) return;
      const q = i.fields.getTextInputValue('query').trim();
      if (i.isFromMessage()) {
        await i.deferUpdate();
        await i.editReply(renderLibraryView(ctx.library, q));
      } else {
        await i.reply({ ...renderLibraryView(ctx.library, q), flags: MessageFlags.Ephemeral });
      }
      return;
    }
    case 'lclear':
      await i.deferUpdate();
      await i.editReply(renderLibraryView(ctx.library, ''));
      return;
    case 'lpage':
      await i.deferUpdate();
      await i.editReply(renderLibraryView(ctx.library, query, intArg(args[0])));
      return;
    case 'lsel':
      if (!i.isStringSelectMenu()) return;
      await i.deferUpdate();
      await i.editReply(
        renderLibraryView(ctx.library, query, intArg(args[0]), trackIdArg(i.values[0])),
      );
      return;
  }

  // Действия, которые меняют очередь: при необходимости бот заходит в канал.
  const id = trackIdArg(args[0]);
  const track = id ? ctx.library.get(id) : undefined;
  if (action !== 'laddall' && !track) {
    await tell(i, 'Трек не найден — возможно, библиотеку пересканировали.');
    return;
  }
  await i.deferUpdate();
  const result = await ensureConnected(ctx, i.member, null);
  if (typeof result === 'string') {
    await tell(i, result);
    return;
  }
  const player = result;
  const page = pageFromMessage(i);
  let notice: string;
  if (action === 'laddall') {
    const ids = ctx.library.search(query).map((t) => t.id);
    const { started } = await player.enqueue(ids);
    notice = `📥 Добавлено треков: ${ids.length}${started ? ' — играет' : ''}.`;
  } else if (action === 'ladd') {
    const { started } = await player.enqueue([track!.id]);
    notice = started
      ? `▶️ Играет: ${trackLabel(track!)}`
      : `➕ В очереди (позиция ${player.queue.length}): ${trackLabel(track!)}`;
  } else if (action === 'lnext') {
    const { started } = await player.enqueueNext(track!.id);
    notice = started ? `▶️ Играет: ${trackLabel(track!)}` : `⏭️ Следующим: ${trackLabel(track!)}`;
  } else {
    await player.playNow(track!.id);
    notice = `▶️ Играет: ${trackLabel(track!)}`;
  }
  await i.editReply(renderLibraryView(ctx.library, query, page, track?.id, notice));
}

/** Текущая страница окна библиотеки — из подписи «Страница N из M». */
function pageFromMessage(i: PanelInteraction): number {
  const footer = i.message?.embeds[0]?.footer?.text ?? '';
  return intArg(/Страница (\d+)/.exec(footer)?.[1]) ?? 1;
}

// --- Итог загрузки ---

async function uploadAction(
  ctx: BotContext,
  i: PanelInteraction,
  action: string,
  args: string[],
): Promise<void> {
  const ids = (takeBatch(args[0] ?? '') ?? []).filter((id) => ctx.library.get(id));
  if (ids.length === 0) {
    await tell(i, 'Кнопка устарела. Найдите треки через «Все треки» или /play.');
    return;
  }
  await i.deferUpdate();
  const result = await ensureConnected(ctx, i.member, i.channelId);
  if (typeof result === 'string') {
    await tell(i, result);
    return;
  }
  if (action === 'uplay') {
    await result.playNowMany(ids);
    await tell(i, `▶️ Играет: ${trackLabel(ctx.library.get(ids[0]!)!)}`);
  } else {
    const { started } = await result.enqueue(ids);
    await tell(i, `➕ Добавлено в очередь: ${ids.length}${started ? ' — играет' : ''}.`);
  }
}
