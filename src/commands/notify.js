import {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { env } from '../config/env.js';
import {
  addTagTargets,
  clearTagTargets,
  getBotConfig,
  getEffectivePoeCookie,
  getRateLimitState,
  removeTagTargets,
  setNotificationChannel,
  setPoeSession,
  setPollingEnabled,
} from '../db/configRepository.js';
import { countSoldItems, getLatestSoldItem } from '../db/itemRepository.js';
import { getDb, isMongoConnected } from '../db/mongo.js';
import { formatMentions, sendSoldItemNotification } from '../services/notifier.js';
import { formatInterval, getPollerStatus } from '../services/tradePoller.js';
import { formatDiscordTimestamp } from '../utils/poeFormatter.js';
import { formatRateLimitSummary } from '../utils/poeRateLimiter.js';

export const notifyCommand = {
  data: new SlashCommandBuilder()
    .setName('notify')
    .setDescription('Manage PoE 2 sold item notifications')
    .addSubcommand((sub) =>
      sub
        .setName('channel')
        .setDescription('Lock bot commands & notifications to a channel')
        .addChannelOption((opt) =>
          opt
            .setName('target')
            .setDescription('Channel to lock (default: current channel)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('tag')
        .setDescription('Add a user or role to mention')
        .addUserOption((opt) =>
          opt.setName('user').setDescription('User to tag').setRequired(false)
        )
        .addRoleOption((opt) =>
          opt.setName('role').setDescription('Role to tag').setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('untag')
        .setDescription('Remove a user/role (leave empty to clear all tags)')
        .addUserOption((opt) =>
          opt.setName('user').setDescription('User to remove').setRequired(false)
        )
        .addRoleOption((opt) =>
          opt.setName('role').setDescription('Role to remove').setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('session')
        .setDescription('Update POESESSID cookie (Admin only)')
        .addStringOption((opt) =>
          opt.setName('id').setDescription('New POESESSID value').setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub.setName('toggle').setDescription('Turn automatic polling ON or OFF')
    )
    .addSubcommand((sub) =>
      sub.setName('status').setDescription('Show bot status, mentions, session & rate limit')
    )
    .addSubcommand((sub) =>
      sub.setName('test').setDescription('Send a test notification from MongoDB')
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'channel') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const channel = interaction.options.getChannel('target') || interaction.channel;
      const updated = await setNotificationChannel(channel.id);

      await interaction.editReply(
        `✅ Locked bot & notifications to <#${updated.channelId}> only.`
      );
      return;
    }

    if (sub === 'tag') {
      const user = interaction.options.getUser('user');
      const role = interaction.options.getRole('role');

      if (!user && !role) {
        await interaction.reply({
          content: 'Select at least one `user` or `role` to tag.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const updated = await addTagTargets({ userId: user?.id || null, roleId: role?.id || null });
      const { text: mentions } = formatMentions(updated);

      await interaction.editReply(`✅ Mentions: ${mentions}`);
      return;
    }

    if (sub === 'untag') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const user = interaction.options.getUser('user');
      const role = interaction.options.getRole('role');

      if (!user && !role) {
        await clearTagTargets();
        await interaction.editReply('✅ Cleared all mentions.');
        return;
      }

      const updated = await removeTagTargets({
        userId: user?.id || null,
        roleId: role?.id || null,
      });
      const { text: mentions } = formatMentions(updated);

      await interaction.editReply(`✅ Mentions: ${mentions || '_None_'}`);
      return;
    }

    if (sub === 'session') {
      const isAdmin = Boolean(
        interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ||
          interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
      );

      if (!isAdmin) {
        await interaction.reply({
          content: '🚫 Only server admins can update `POESESSID`.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const rawSession = interaction.options.getString('id', true);
      await setPoeSession(rawSession);

      await interaction.editReply(
        '✅ Session updated and saved to MongoDB. Active immediately.'
      );
      return;
    }

    if (sub === 'toggle') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const current = await getBotConfig();
      const nextEnabled = !current.enabled;
      await setPollingEnabled(nextEnabled);
      await interaction.editReply(
        nextEnabled
          ? `✅ Auto polling **ON** (every **${formatInterval(env.pollIntervalSeconds)}**).`
          : '⏸️ Auto polling **OFF**.'
      );
      return;
    }

    if (sub === 'status') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const [config, soldCount, savedRateLimit, sessionInfo] = await Promise.all([
        getBotConfig(),
        countSoldItems(),
        getRateLimitState(),
        getEffectivePoeCookie(),
      ]);
      const poller = getPollerStatus();
      const { text: mentions } = formatMentions(config);
      const activeRateLimit = poller.lastRateLimit || savedRateLimit?.rateLimitInfo || null;
      const sessionDisplay = sessionInfo.cookie
        ? `Configured (${sessionInfo.source}${
            sessionInfo.updatedAt ? ` • ${formatDiscordTimestamp(sessionInfo.updatedAt, 'R')}` : ''
          })`
        : '_Not configured_';

      const embed = new EmbedBuilder()
        .setColor(config.enabled ? 0x57f287 : 0xed4245)
        .setTitle('⚙️ PoE 2 Bot Status')
        .addFields(
          {
            name: 'Polling',
            value: config.enabled ? `ON (every **${poller.intervalLabel}**)` : 'OFF',
            inline: true,
          },
          {
            name: 'MongoDB',
            value: isMongoConnected() ? `Connected (\`${getDb().databaseName}\`)` : 'Disconnected',
            inline: true,
          },
          {
            name: 'Sold Items',
            value: `**${soldCount}**`,
            inline: true,
          },
          {
            name: 'Channel',
            value: config.channelId ? `<#${config.channelId}>` : '_Not set (`/notify channel`)_',
            inline: false,
          },
          {
            name: 'Mentions',
            value: mentions || '_None_',
            inline: false,
          },
          {
            name: 'Session',
            value: sessionDisplay,
            inline: false,
          },
          {
            name: 'Last / Next Sync',
            value: `${formatDiscordTimestamp(poller.lastSyncAt, 'R')} / ${formatDiscordTimestamp(poller.nextSyncAt, 'R')}`,
            inline: false,
          },
          {
            name: 'PoE Rate Limit',
            value: formatRateLimitSummary(activeRateLimit),
            inline: false,
          }
        )
        .setTimestamp();

      if (poller.lastError) {
        embed.addFields({
          name: 'Last Error',
          value: `\`${poller.lastError.slice(0, 500)}\``,
          inline: false,
        });
      }

      await interaction.editReply({ embeds: [embed] });
      return;
    }

    if (sub === 'test') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const config = await getBotConfig();
      if (!config.channelId) {
        await interaction.editReply('No channel configured. Run `/notify channel` first.');
        return;
      }

      const sampleItem = await getLatestSoldItem();
      if (!sampleItem) {
        await interaction.editReply('No sold items in MongoDB yet.');
        return;
      }

      const result = await sendSoldItemNotification(interaction.client, {
        channelId: config.channelId,
        userIds: config.userIds,
        roleIds: config.roleIds,
        itemDoc: sampleItem,
        heading: '🧪 [TEST] New Item Sold',
      });

      await interaction.editReply(
        `✅ Sent test for **${sampleItem.displayName}** to <#${result.channelId}>.`
      );
    }
  },
};
