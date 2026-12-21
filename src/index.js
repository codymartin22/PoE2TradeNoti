import { Client, Events, GatewayIntentBits, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { env, validateEnv } from './config/env.js';
import { getBotConfig } from './db/configRepository.js';
import { closeMongo, connectMongo } from './db/mongo.js';
import { allCommands, deployCommands } from './deploy-commands.js';
import { handleHistoryComponentInteraction } from './commands/history.js';
import { startIngestServer, stopIngestServer } from './services/ingestServer.js';
import { startContinuousPolling, stopContinuousPolling } from './services/tradePoller.js';

validateEnv();

const commandMap = new Map(allCommands.map((cmd) => [cmd.data.name, cmd]));

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`[Bot] Logged in as ${readyClient.user.tag}`);

  if (env.autoDeployCommands) {
    try {
      await deployCommands();
    } catch (error) {
      console.error('[Bot] Failed to auto-deploy slash commands:', error.message);
    }
  }

  if (env.pollingEnabled) {
    await startContinuousPolling(readyClient);
  } else {
    console.log('[Poller] Direct PoE API polling is disabled (POLLING_ENABLED=false).');
  }

  startIngestServer(readyClient);
});

function isAdminChannelCommand(interaction) {
  if (!interaction.isChatInputCommand()) return false;
  if (interaction.commandName !== 'notify') return false;
  if (interaction.options.getSubcommand(false) !== 'channel') return false;
  return Boolean(
    interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ||
      interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
  );
}

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    const isSupportedInteraction =
      interaction.isChatInputCommand() ||
      interaction.isButton() ||
      interaction.isStringSelectMenu();
    if (!isSupportedInteraction) return;

    const config = await getBotConfig();
    const allowedChannelId = config.channelId;

    // Chưa setup channel: chỉ cho phép chạy /notify channel để chọn kênh
    if (!allowedChannelId) {
      const isInitialSetup =
        interaction.isChatInputCommand() &&
        interaction.commandName === 'notify' &&
        interaction.options.getSubcommand(false) === 'channel';

      if (!isInitialSetup) {
        await interaction.reply({
          content: '⚠️ Run `/notify channel` in your target channel first.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
    } else if (interaction.channelId !== allowedChannelId && !isAdminChannelCommand(interaction)) {
      // Đã setup channel: chặn toàn bộ lệnh & nút bấm ở mọi channel khác
      await interaction.reply({
        content: `🚫 This bot is restricted to <#${allowedChannelId}> only. Please use commands in that channel.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.isButton() || interaction.isStringSelectMenu()) {
      await handleHistoryComponentInteraction(interaction);
      return;
    }

    const command = commandMap.get(interaction.commandName);
    if (!command) return;

    await command.execute(interaction);
  } catch (error) {
    console.error('[Interaction] Error:', error);
    const errorMessage = `An error occurred: ${error.message}`;

    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: errorMessage }).catch(() => {});
    } else if (interaction.isRepliable()) {
      await interaction.reply({ content: errorMessage, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
});

let isShuttingDown = false;
async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log(`[Bot] Received ${signal}, shutting down...`);
  stopContinuousPolling();
  await stopIngestServer().catch(() => {});
  client.destroy();
  await closeMongo().catch(() => {});
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

async function bootstrap() {
  await connectMongo();
  await client.login(env.discordToken);
}

bootstrap().catch(async (error) => {
  console.error('[Bot] Startup failed:', error.message);
  await closeMongo().catch(() => {});
  process.exit(1);
});
