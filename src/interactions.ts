import { MessageFlags, type Interaction } from 'discord.js';
import { commandMap, messageCommandMap } from './commands/index.js';
import type { BotContext } from './context.js';
import { handlePanelInteraction } from './panel/handlers.js';
import { PANEL_PREFIX } from './panel/ids.js';

const MSG_ERROR = 'Что-то пошло не так. Попробуйте ещё раз.';

export async function handleInteraction(ctx: BotContext, i: Interaction): Promise<void> {
  if (!i.inCachedGuild()) {
    if (i.isRepliable()) {
      await i.reply({ content: 'Бот работает только на сервере.', flags: MessageFlags.Ephemeral });
    }
    return;
  }

  if (i.isAutocomplete()) {
    const cmd = commandMap.get(i.commandName);
    try {
      await cmd?.autocomplete?.(ctx, i);
    } catch (err) {
      ctx.log.warn({ err, guildId: i.guildId, command: i.commandName }, 'Ошибка автодополнения');
    }
    return;
  }

  if (
    (i.isButton() || i.isStringSelectMenu() || i.isModalSubmit()) &&
    i.customId.startsWith(`${PANEL_PREFIX}:`)
  ) {
    try {
      await handlePanelInteraction(ctx, i);
    } catch (err) {
      ctx.log.error({ err, guildId: i.guildId, customId: i.customId }, 'Ошибка панели');
      try {
        if (i.deferred || i.replied) {
          await i.followUp({ content: MSG_ERROR, flags: MessageFlags.Ephemeral });
        } else {
          await i.reply({ content: MSG_ERROR, flags: MessageFlags.Ephemeral });
        }
      } catch {
        // Взаимодействие могло истечь.
      }
    }
    return;
  }

  if (i.isMessageContextMenuCommand()) {
    const cmd = messageCommandMap.get(i.commandName);
    if (!cmd) return;
    try {
      await cmd.execute(ctx, i);
    } catch (err) {
      ctx.log.error({ err, guildId: i.guildId, command: i.commandName }, 'Ошибка команды');
      try {
        if (i.deferred || i.replied) await i.editReply({ content: MSG_ERROR, embeds: [] });
        else await i.reply({ content: MSG_ERROR, flags: MessageFlags.Ephemeral });
      } catch {
        // Взаимодействие могло истечь.
      }
    }
    return;
  }

  if (i.isChatInputCommand()) {
    const cmd = commandMap.get(i.commandName);
    if (!cmd) return;
    const started = Date.now();
    try {
      await cmd.execute(ctx, i);
      ctx.log.debug(
        { guildId: i.guildId, command: i.commandName, ms: Date.now() - started },
        'Команда выполнена',
      );
    } catch (err) {
      ctx.log.error({ err, guildId: i.guildId, command: i.commandName }, 'Ошибка команды');
      try {
        if (i.deferred || i.replied) await i.editReply({ content: MSG_ERROR, embeds: [] });
        else await i.reply({ content: MSG_ERROR, flags: MessageFlags.Ephemeral });
      } catch {
        // Взаимодействие могло истечь — ничего не поделать.
      }
    }
  }
}
