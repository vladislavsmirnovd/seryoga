import { REST, Routes } from 'discord.js';
import { commandDefinitions } from './commands/index.js';
import { ConfigError, loadDotEnv, parseDeployConfig } from './config.js';

loadDotEnv();

try {
  const { token, clientId, guildId } = parseDeployConfig(process.env);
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
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}
