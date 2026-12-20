import { DiscordAPIError, REST, RESTJSONErrorCodes, Routes } from 'discord.js';
import { commandDefinitions } from './commands/index.js';
import { ConfigError, loadDotEnv, parseDeployConfig } from './config.js';
import { inviteUrl } from './invite.js';

loadDotEnv();

let config;
try {
  config = parseDeployConfig(process.env);
} catch (err) {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}

const { token, clientId, guildId } = config;
try {
  const rest = new REST().setToken(token);
  const route = guildId
    ? Routes.applicationGuildCommands(clientId, guildId)
    : Routes.applicationCommands(clientId);
  await rest.put(route, { body: commandDefinitions });
  console.log(
    `Зарегистрировано команд: ${commandDefinitions.length} ` +
      (guildId ? `(сервер ${guildId}, появятся сразу)` : '(глобально, появятся в течение часа)'),
  );
} catch (err) {
  if (err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.MissingAccess) {
    console.error(
      `Бот ещё не добавлен на сервер ${guildId ?? ''}. Пригласите его по ссылке и повторите:\n` +
        inviteUrl(clientId, guildId),
    );
  } else if (err instanceof DiscordAPIError && err.status === 401) {
    console.error('Discord не принял DISCORD_TOKEN. Проверьте токен в .env.');
  } else {
    console.error(err);
  }
  process.exit(1);
}
