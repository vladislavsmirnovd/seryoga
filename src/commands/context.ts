import {
  ApplicationCommandType,
  ContextMenuCommandBuilder,
  InteractionContextType,
  type MessageContextMenuCommandInteraction,
} from 'discord.js';
import type { BotContext } from '../context.js';
import { isMp3Attachment, runUpload } from '../upload/flow.js';

export interface MessageCommand {
  data: ContextMenuCommandBuilder;
  execute(ctx: BotContext, i: MessageContextMenuCommandInteraction<'cached'>): Promise<void>;
}

/** ПКМ по сообщению → Приложения → «Загрузить в seryoga»: забирает все MP3 из сообщения. */
export const uploadFromMessage: MessageCommand = {
  data: new ContextMenuCommandBuilder()
    .setName('Загрузить в seryoga')
    .setType(ApplicationCommandType.Message)
    .setContexts(InteractionContextType.Guild),
  async execute(ctx, i) {
    const files = [...i.targetMessage.attachments.values()].filter(isMp3Attachment);
    await runUpload(ctx, i, files);
  },
};

export const messageCommands: MessageCommand[] = [uploadFromMessage];
