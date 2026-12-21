import crypto from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { getBotConfig } from '../db/configRepository.js';
import { querySoldHistory } from '../db/itemRepository.js';
import { buildRichItemMessagePayload, sendSoldItemNotification } from '../services/notifier.js';
import { formatPricePlain } from '../utils/poeFormatter.js';

const SESSION_TTL_MS = 15 * 60 * 1000;
const historySessions = new Map();

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [id, session] of historySessions.entries()) {
    if (now - session.createdAt > SESSION_TTL_MS) {
      historySessions.delete(id);
    }
  }
}

function createHistorySession({ userId, items, totalCount }) {
  pruneExpiredSessions();
  const id = crypto.randomBytes(5).toString('hex');
  const session = {
    id,
    userId,
    items,
    totalCount,
    index: 0,
    createdAt: Date.now(),
  };
  historySessions.set(id, session);
  return session;
}

function summarizeCurrencies(items) {
  const totals = new Map();
  for (const item of items) {
    const currency = (item.price?.currency || 'unknown').toLowerCase();
    const amount = Number(item.price?.amount || 0);
    totals.set(currency, (totals.get(currency) || 0) + amount);
  }
  if (totals.size === 0) return 'N/A';
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([currency, amount]) => formatPricePlain({ amount, currency }))
    .join(' • ');
}

function buildInteractiveComponents(session) {
  const { id, items, index } = session;
  const total = items.length;

  const navRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`history_nav:${id}:prev`)
      .setLabel('◀ Prev')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(index <= 0),
    new ButtonBuilder()
      .setCustomId(`history_nav:${id}:page`)
      .setLabel(`${index + 1} / ${total}`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`history_nav:${id}:next`)
      .setLabel('Next ▶')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(index >= total - 1),
    new ButtonBuilder()
      .setCustomId(`history_nav:${id}:share`)
      .setLabel('📢 Share')
      .setStyle(ButtonStyle.Success)
  );

  const rows = [navRow];

  if (total > 1) {
    const options = items.slice(0, 25).map((item, idx) => {
      const label = `#${idx + 1} ${item.displayName || 'Item'}`.slice(0, 100);
      const desc = `${formatPricePlain(item.price)} • ${item.rarity || 'Normal'}`.slice(0, 100);
      return new StringSelectMenuOptionBuilder()
        .setLabel(label)
        .setDescription(desc)
        .setValue(String(idx))
        .setDefault(idx === index);
    });

    const selectRow = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`history_select:${id}`)
        .setPlaceholder('Select an item from trade history...')
        .addOptions(options)
    );

    rows.push(selectRow);
  }

  return rows;
}

async function renderSessionCardMessage(session) {
  const currentItem = session.items[session.index];
  const pageInfo = `Item ${session.index + 1}/${session.items.length} (Total in DB: ${session.totalCount})`;

  const { embed, files } = await buildRichItemMessagePayload(currentItem, {
    heading: '📜 Trade History',
    pageInfo,
  });

  const summaryLine = `📜 **Trade History** • Item **${session.index + 1}/${session.items.length}** (Total: **${session.totalCount}**) • Total Value: ${summarizeCurrencies(session.items)}`;

  return {
    content: summaryLine,
    embeds: [embed],
    files,
    components: buildInteractiveComponents(session),
  };
}

export async function handleHistoryComponentInteraction(interaction) {
  const customId = interaction.customId || '';
  if (!customId.startsWith('history_nav:') && !customId.startsWith('history_select:')) {
    return false;
  }

  const parts = customId.split(':');
  const sessionId = parts[1];
  const action = parts[2];

  const session = historySessions.get(sessionId);
  if (!session) {
    await interaction.reply({
      content: 'This history session has expired. Please run `/history` again.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (customId.startsWith('history_nav:') && action === 'share') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const itemDoc = session.items[session.index];
    const config = await getBotConfig();
    if (!config.channelId) {
      await interaction.editReply('No channel configured. Run `/notify channel` first.');
      return true;
    }

    const result = await sendSoldItemNotification(interaction.client, {
      channelId: config.channelId,
      userIds: [],
      roleIds: [],
      itemDoc,
      heading: '📜 Trade History',
    });

    await interaction.editReply(`Shared **${itemDoc.displayName}** to <#${result.channelId}>.`);
    return true;
  }

  if (customId.startsWith('history_nav:')) {
    if (action === 'prev' && session.index > 0) {
      session.index -= 1;
    } else if (action === 'next' && session.index < session.items.length - 1) {
      session.index += 1;
    }
  } else if (customId.startsWith('history_select:') && interaction.isStringSelectMenu()) {
    const selectedIdx = Number.parseInt(interaction.values[0], 10);
    if (!Number.isNaN(selectedIdx) && selectedIdx >= 0 && selectedIdx < session.items.length) {
      session.index = selectedIdx;
    }
  }

  session.createdAt = Date.now();
  await interaction.deferUpdate();

  const messagePayload = await renderSessionCardMessage(session);
  await interaction.editReply({
    ...messagePayload,
    attachments: [],
  });

  return true;
}

export const historyCommand = {
  data: new SlashCommandBuilder()
    .setName('history')
    .setDescription('View PoE 2 sold item history from DB')
    .addIntegerOption((opt) =>
      opt
        .setName('limit')
        .setDescription('Items to load (1-20, default 10)')
        .setMinValue(1)
        .setMaxValue(20)
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('search')
        .setDescription('Filter by item name, rarity, or currency')
        .setRequired(false)
    ),

  async execute(interaction) {
    await interaction.deferReply();

    const limit = interaction.options.getInteger('limit') ?? 10;
    const search = interaction.options.getString('search');

    const { items, totalCount } = await querySoldHistory({ limit, search });

    if (items.length === 0) {
      await interaction.editReply('No sold items found in MongoDB.');
      return;
    }

    const session = createHistorySession({
      userId: interaction.user.id,
      items,
      totalCount,
    });
    const payload = await renderSessionCardMessage(session);
    await interaction.editReply(payload);
  },
};
