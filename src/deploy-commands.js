import { REST, Routes } from 'discord.js';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { env, validateEnv } from './config/env.js';
import { helpCommand } from './commands/help.js';
import { historyCommand } from './commands/history.js';
import { notifyCommand } from './commands/notify.js';

export const allCommands = [historyCommand, notifyCommand, helpCommand];

export async function deployCommands() {
  validateEnv({ requireMongo: false });

  const commands = allCommands.map((cmd) => cmd.data.toJSON());
  const rest = new REST({ version: '10' }).setToken(env.discordToken);

  if (env.discordGuildId) {
    await rest.put(Routes.applicationGuildCommands(env.discordClientId, env.discordGuildId), {
      body: commands,
    });
    console.log(
      `[Commands] Registered ${commands.length} slash commands (/history, /notify, /help) for Guild ID ${env.discordGuildId}.`
    );
  } else {
    await rest.put(Routes.applicationCommands(env.discordClientId), {
      body: commands,
    });
    console.log(
      `[Commands] Registered ${commands.length} slash commands (/history, /notify, /help) globally.`
    );
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  deployCommands().catch((error) => {
    console.error('[Commands] Failed to deploy slash commands:', error);
    process.exit(1);
  });
}
