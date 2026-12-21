import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';

export const helpCommand = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Show all available bot commands'),

  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('📖 PoE 2 Trade Bot — Commands')
      .addFields(
        {
          name: '📜 Trade History (MongoDB)',
          value: [
            '`/history [limit] [search]` — Browse sold item history with item card images',
            '• `limit`: number of items to load (1–20, default 10)',
            '• `search`: filter by item name, rarity, or currency',
          ].join('\n'),
          inline: false,
        },
        {
          name: '🔔 Notifications & Setup',
          value: [
            '`/notify channel [target]` — Lock bot & notifications to a single channel',
            '`/notify tag [user] [role]` — Add a user or role to mention on new sales',
            '`/notify untag [user] [role]` — Remove a user/role (empty = clear all)',
            '`/notify session <id>` — Update `POESESSID` cookie (Admin only)',
            '`/notify toggle` — Turn automatic 15-minute polling ON / OFF',
            '`/notify status` — View channel, mentions, session status, and rate limits',
            '`/notify test` — Send a test notification using the latest item in DB',
          ].join('\n'),
          inline: false,
        }
      )
      .setFooter({ text: 'Path of Exile 2 Trade Bot' })
      .setTimestamp();

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};
