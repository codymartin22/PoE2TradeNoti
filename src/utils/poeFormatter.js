import { EmbedBuilder } from 'discord.js';
import { env } from '../config/env.js';

const FRAME_TYPE_LABELS = {
  0: 'Normal',
  1: 'Magic',
  2: 'Rare',
  3: 'Unique',
  4: 'Gem',
  5: 'Currency',
  6: 'Divination Card',
  7: 'Quest',
  8: 'Prophecy',
  9: 'Foil',
};

const RARITY_COLORS = {
  unique: 0xaf6025,
  rare: 0xf5d76e,
  magic: 0x8888ff,
  currency: 0xaa9e82,
  gem: 0x1ba29b,
  normal: 0xc8c8c8,
  foil: 0x82ad6a,
};

const CURRENCY_ICONS = {
  divine: '💎',
  mirror: '🪞',
  exalted: '🟠',
  chaos: '🟡',
  annul: '🔵',
  vaal: '🔴',
  regal: '👑',
  alchemy: '🧪',
  alch: '🧪',
};

export function cleanPoeText(text) {
  if (!text) return '';
  return String(text)
    .replace(/\[([^|\]]+)\|([^\]]+)\]/g, '$2')
    .replace(/\[([^\]]+)\]/g, '$1')
    .replace(/\r\n?/g, '\n')
    .trim();
}

function extractModLines(mods) {
  if (!Array.isArray(mods)) return [];
  return mods
    .map((m) => (typeof m === 'string' ? m : m?.description))
    .map(cleanPoeText)
    .filter(Boolean);
}

function extractProperties(properties) {
  if (!Array.isArray(properties)) return [];
  return properties
    .map((prop) => {
      const name = cleanPoeText(prop?.name);
      const values = Array.isArray(prop?.values)
        ? prop.values
            .map((v) => (Array.isArray(v) ? cleanPoeText(v[0]) : cleanPoeText(v)))
            .filter(Boolean)
        : [];
      if (name && values.length > 0) return `${name}: ${values.join(', ')}`;
      return name || values.join(', ');
    })
    .filter(Boolean);
}

function extractRequirements(requirements) {
  if (!Array.isArray(requirements)) return [];
  return requirements
    .map((req) => {
      const name = cleanPoeText(req?.name);
      const values = Array.isArray(req?.values)
        ? req.values
            .map((v) => (Array.isArray(v) ? cleanPoeText(v[0]) : cleanPoeText(v)))
            .filter(Boolean)
        : [];
      if (name && values.length > 0) return `${name} ${values.join(' ')}`;
      return name || values.join(' ');
    })
    .filter(Boolean);
}

export function parsePoeTradeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;

  const item = entry.item && typeof entry.item === 'object' ? entry.item : entry;
  const itemId = String(entry.item_id || item.id || '').trim();
  if (!itemId) return null;

  const name = cleanPoeText(item.name || '');
  const typeLine = cleanPoeText(item.typeLine || item.baseType || '');
  const baseType = cleanPoeText(item.baseType || item.typeLine || '');
  const displayName =
    name && typeLine && name !== typeLine ? `${name} — ${typeLine}` : name || typeLine || 'Unknown Item';

  const rarity =
    cleanPoeText(item.rarity || item.frameTypeId || FRAME_TYPE_LABELS[item.frameType] || 'Normal') ||
    'Normal';

  const priceRaw = entry.price || entry.listing?.price || null;
  const price = priceRaw
    ? {
        amount: Number(priceRaw.amount ?? 0),
        currency: String(priceRaw.currency || 'unknown').trim().toLowerCase(),
      }
    : { amount: 0, currency: 'unknown' };

  const soldAt = entry.time ? new Date(entry.time) : null;

  return {
    itemId,
    league: cleanPoeText(item.league || ''),
    name,
    typeLine,
    baseType,
    displayName,
    rarity,
    frameType: item.frameType ?? null,
    ilvl: typeof item.ilvl === 'number' ? item.ilvl : null,
    iconUrl: typeof item.icon === 'string' && item.icon.trim() ? item.icon.trim() : null,
    price,
    properties: extractProperties(item.properties),
    requirements: extractRequirements(item.requirements),
    grantedSkills: extractProperties(item.grantedSkills),
    implicitMods: extractModLines(item.implicitMods),
    explicitMods: extractModLines(item.explicitMods),
    descrText: cleanPoeText(item.descrText || ''),
    flavourText: Array.isArray(item.flavourText)
      ? item.flavourText.map(cleanPoeText).filter(Boolean)
      : [],
    soldAt: soldAt && !Number.isNaN(soldAt.getTime()) ? soldAt : null,
    rawItem: item,
  };
}

export function getRarityColor(rarity) {
  const key = String(rarity || '').trim().toLowerCase();
  return RARITY_COLORS[key] ?? 0x5865f2;
}

export function formatPrice(price) {
  if (!price || !price.currency || price.currency === 'unknown') {
    return 'N/A';
  }
  const currency = String(price.currency).toLowerCase();
  const icon = CURRENCY_ICONS[currency] || '💰';
  return `${icon} **${price.amount} ${currency}**`;
}

export function formatPricePlain(price) {
  if (!price || !price.currency || price.currency === 'unknown') {
    return 'N/A';
  }
  const currency = String(price.currency).toLowerCase();
  const icon = CURRENCY_ICONS[currency] || '💰';
  return `${icon} ${price.amount} ${currency}`;
}

export function formatDiscordTimestamp(date, style = 'R') {
  if (!date) return 'N/A';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return `<t:${Math.floor(d.getTime() / 1000)}:${style}>`;
}

/**
 * Clean English Discord Embed panel:
 * - Panel shows ONLY Item Name, Sale Price, and Sold Date.
 * - All detailed item stats & mods are rendered inside the attached PoE 2 card image.
 */
export function buildPoeItemEmbed(
  itemDoc,
  { attachedFileName = null, isRenderedCard = false, heading = null, pageInfo = null } = {}
) {
  const titleText = heading || itemDoc.displayName || 'PoE 2 Item';
  const footerParts = [
    pageInfo || null,
    itemDoc.league || 'Path of Exile 2',
  ].filter(Boolean);

  const soldDateValue = itemDoc.soldAt
    ? `${formatDiscordTimestamp(itemDoc.soldAt, 'f')}\n(${formatDiscordTimestamp(itemDoc.soldAt, 'R')})`
    : 'N/A';

  const embed = new EmbedBuilder()
    .setColor(getRarityColor(itemDoc.rarity))
    .setTitle(titleText.slice(0, 256))
    .addFields(
      {
        name: 'Item Name',
        value: `**${itemDoc.displayName || 'Unknown Item'}**`,
        inline: false,
      },
      {
        name: 'Sale Price',
        value: formatPrice(itemDoc.price),
        inline: true,
      },
      {
        name: 'Sold Date',
        value: soldDateValue,
        inline: true,
      }
    )
    .setFooter({ text: footerParts.join(' • ') })
    .setTimestamp(itemDoc.soldAt || new Date());

  const imageRef = attachedFileName ? `attachment://${attachedFileName}` : itemDoc.iconUrl;
  if (imageRef) {
    if (isRenderedCard) {
      embed.setImage(imageRef);
    } else if (env.embedImageMode === 'thumbnail') {
      embed.setThumbnail(imageRef);
    } else {
      embed.setImage(imageRef);
    }
  }

  return embed;
}
