import { Resvg } from '@resvg/resvg-js';
import { AttachmentBuilder } from 'discord.js';
import { env } from '../config/env.js';

const CARD_WIDTH = 780;
const PADDING = 24;
const LEFT_COL_WIDTH = 200;
const COL_GAP = 22;
const RIGHT_COL_X = PADDING + LEFT_COL_WIDTH + COL_GAP;
const RIGHT_COL_WIDTH = CARD_WIDTH - RIGHT_COL_X - PADDING;

const RARITY_THEMES = {
  unique: {
    border: '#af6025',
    headerTop: '#3c1d0d',
    headerBottom: '#1c0f08',
    title: '#f0934f',
    subtitle: '#c98253',
    glow: '#af6025',
    badgeBg: '#462210',
    badgeText: '#f7b27b',
  },
  rare: {
    border: '#c7a446',
    headerTop: '#3b3110',
    headerBottom: '#1b1709',
    title: '#ffe57f',
    subtitle: '#d6c278',
    glow: '#d4af37',
    badgeBg: '#423612',
    badgeText: '#ffea99',
  },
  magic: {
    border: '#6677ff',
    headerTop: '#161e45',
    headerBottom: '#0d1126',
    title: '#99abff',
    subtitle: '#7c90e6',
    glow: '#6677ff',
    badgeBg: '#1d2759',
    badgeText: '#b8c4ff',
  },
  currency: {
    border: '#aa9e82',
    headerTop: '#332c1f',
    headerBottom: '#191610',
    title: '#e8dbb8',
    subtitle: '#bfb395',
    glow: '#aa9e82',
    badgeBg: '#3a3324',
    badgeText: '#f0e5c8',
  },
  gem: {
    border: '#1ba29b',
    headerTop: '#0f3330',
    headerBottom: '#091a19',
    title: '#5ae6de',
    subtitle: '#46b8b2',
    glow: '#1ba29b',
    badgeBg: '#123d39',
    badgeText: '#8bf2ec',
  },
  normal: {
    border: '#7c8291',
    headerTop: '#262930',
    headerBottom: '#14161b',
    title: '#e6e8ed',
    subtitle: '#aeb3bf',
    glow: '#7c8291',
    badgeBg: '#2c303a',
    badgeText: '#d4d8e0',
  },
};

const CURRENCY_BADGE_COLORS = {
  divine: { bg: '#2e1f47', border: '#a855f7', text: '#e9d5ff' },
  mirror: { bg: '#16353a', border: '#22d3ee', text: '#cffafe' },
  exalted: { bg: '#3f2710', border: '#f59e0b', text: '#fde68a' },
  chaos: { bg: '#382e12', border: '#eab308', text: '#fef08a' },
  vaal: { bg: '#3d151b', border: '#ef4444', text: '#fecaca' },
  default: { bg: '#1e293b', border: '#64748b', text: '#e2e8f0' },
};

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getTheme(rarity) {
  const key = String(rarity || 'normal').trim().toLowerCase();
  return RARITY_THEMES[key] || RARITY_THEMES.normal;
}

function getCurrencyStyle(currency) {
  const key = String(currency || '').trim().toLowerCase();
  return CURRENCY_BADGE_COLORS[key] || CURRENCY_BADGE_COLORS.default;
}

function wrapText(text, maxCharsPerLine = 48) {
  const paragraphs = String(text || '').split('\n');
  const lines = [];

  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;

    let current = '';
    for (const word of words) {
      if (!current) {
        current = word;
      } else if (`${current} ${word}`.length <= maxCharsPerLine) {
        current = `${current} ${word}`;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }

  return lines;
}

function formatEnglishDate(date) {
  if (!date) return 'N/A';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return 'N/A';

  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: env.timezone || 'Asia/Ho_Chi_Minh',
      month: 'short',
      day: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

function buildDividerSvg(x, y, width, color) {
  return `
    <line x1="${x}" y1="${y}" x2="${x + width}" y2="${y}" stroke="${color}" stroke-opacity="0.35" stroke-width="1" />
    <circle cx="${x + width / 2}" cy="${y}" r="2.2" fill="${color}" fill-opacity="0.65" />
  `;
}

/**
 * Build an English Path of Exile 2 Item Card SVG containing artwork, price, and all item stats/mods.
 */
export function buildPoeCardSvg(itemDoc, { iconDataUri = null, badgeLabel = 'SOLD' } = {}) {
  const theme = getTheme(itemDoc.rarity);
  const statusText = badgeLabel || 'SOLD';

  const priceAmount = itemDoc.price?.amount ?? 0;
  const priceCurrency = (itemDoc.price?.currency || 'unknown').toUpperCase();
  const priceText =
    itemDoc.price && itemDoc.price.currency && itemDoc.price.currency !== 'unknown'
      ? `${priceAmount} ${priceCurrency}`
      : 'N/A';
  const currencyStyle = getCurrencyStyle(itemDoc.price?.currency);

  const primaryTitle = itemDoc.name || itemDoc.typeLine || itemDoc.displayName || 'Unknown Item';
  const secondaryTitle =
    itemDoc.name && itemDoc.typeLine && itemDoc.name !== itemDoc.typeLine ? itemDoc.typeLine : '';

  const headerHeight = secondaryTitle ? 106 : 86;
  const bodyTopY = headerHeight + 20;

  const rightElements = [];
  let cursorY = bodyTopY;

  const pushDivider = () => {
    cursorY += 6;
    rightElements.push(buildDividerSvg(RIGHT_COL_X, cursorY, RIGHT_COL_WIDTH, theme.border));
    cursorY += 16;
  };

  let hasPreviousSection = false;

  // 1. Properties
  const properties = Array.isArray(itemDoc.properties) ? itemDoc.properties : [];
  if (properties.length > 0) {
    for (const prop of properties) {
      const colonIdx = prop.indexOf(':');
      if (colonIdx > 0) {
        const label = prop.slice(0, colonIdx + 1);
        const val = prop.slice(colonIdx + 1).trim();
        rightElements.push(
          `<text x="${RIGHT_COL_X}" y="${cursorY + 14}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="15" fill="#9ca3af">${escapeXml(label)} <tspan fill="#f3f4f6" font-weight="600">${escapeXml(val)}</tspan></text>`
        );
      } else {
        rightElements.push(
          `<text x="${RIGHT_COL_X}" y="${cursorY + 14}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="600" fill="#d1d5db">${escapeXml(prop)}</text>`
        );
      }
      cursorY += 22;
    }
    hasPreviousSection = true;
  }

  // 2. Requirements
  const requirements = Array.isArray(itemDoc.requirements) ? itemDoc.requirements : [];
  if (requirements.length > 0) {
    const reqText = `Requires: ${requirements.join(', ')}`;
    for (const line of wrapText(reqText, 54)) {
      rightElements.push(
        `<text x="${RIGHT_COL_X}" y="${cursorY + 14}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="14" fill="#9ca3af">${escapeXml(line)}</text>`
      );
      cursorY += 20;
    }
    hasPreviousSection = true;
  }

  // 3. Granted Skills
  const grantedSkills = Array.isArray(itemDoc.grantedSkills) ? itemDoc.grantedSkills : [];
  if (grantedSkills.length > 0) {
    if (hasPreviousSection) pushDivider();
    for (const skill of grantedSkills) {
      for (const line of wrapText(skill, 50)) {
        rightElements.push(
          `<text x="${RIGHT_COL_X}" y="${cursorY + 14}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="600" fill="#5eead4">${escapeXml(line)}</text>`
        );
        cursorY += 22;
      }
    }
    hasPreviousSection = true;
  }

  // 4. Implicit Mods
  const implicitMods = Array.isArray(itemDoc.implicitMods) ? itemDoc.implicitMods : [];
  if (implicitMods.length > 0) {
    if (hasPreviousSection) pushDivider();
    for (const mod of implicitMods) {
      const wrapped = wrapText(mod, 50);
      wrapped.forEach((line, idx) => {
        const xPos = idx === 0 ? RIGHT_COL_X : RIGHT_COL_X + 16;
        const prefix = idx === 0 ? '◆ ' : '';
        rightElements.push(
          `<text x="${xPos}" y="${cursorY + 14}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="15" fill="#c7d2fe">${escapeXml(prefix + line)}</text>`
        );
        cursorY += 22;
      });
    }
    hasPreviousSection = true;
  }

  // 5. Explicit Mods
  const explicitMods = Array.isArray(itemDoc.explicitMods) ? itemDoc.explicitMods : [];
  if (explicitMods.length > 0) {
    if (hasPreviousSection) pushDivider();
    for (const mod of explicitMods) {
      const wrapped = wrapText(mod, 50);
      wrapped.forEach((line, idx) => {
        const xPos = idx === 0 ? RIGHT_COL_X : RIGHT_COL_X + 13;
        const prefix = idx === 0 ? '• ' : '';
        rightElements.push(
          `<text x="${xPos}" y="${cursorY + 14}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="15" fill="#8faeff">${escapeXml(prefix + line)}</text>`
        );
        cursorY += 22;
      });
    }
    hasPreviousSection = true;
  }

  // 6. Description / Flavour text
  const descrText = itemDoc.descrText || '';
  if (descrText && explicitMods.length === 0) {
    if (hasPreviousSection) pushDivider();
    for (const line of wrapText(descrText, 54)) {
      rightElements.push(
        `<text x="${RIGHT_COL_X}" y="${cursorY + 14}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="14" fill="#cbd5e1">${escapeXml(line)}</text>`
      );
      cursorY += 20;
    }
    hasPreviousSection = true;
  }

  const flavourLines = Array.isArray(itemDoc.flavourText) ? itemDoc.flavourText : [];
  if (flavourLines.length > 0) {
    if (hasPreviousSection) pushDivider();
    const joinedFlavour = flavourLines.slice(0, 4).join('\n');
    for (const line of wrapText(joinedFlavour, 54).slice(0, 5)) {
      rightElements.push(
        `<text x="${RIGHT_COL_X}" y="${cursorY + 13}" font-family="Georgia, Liberation Serif, DejaVu Serif, serif" font-style="italic" font-size="13.5" fill="#c28e64">${escapeXml(line)}</text>`
      );
      cursorY += 19;
    }
  }

  if (rightElements.length === 0) {
    rightElements.push(
      `<text x="${RIGHT_COL_X}" y="${cursorY + 16}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="15" fill="#94a3b8">No detailed item stats available.</text>`
    );
    cursorY += 28;
  }

  const artBoxSize = 200;
  const leftBottomY = bodyTopY + artBoxSize + 82;
  const cardHeight = Math.max(cursorY + 24, leftBottomY + 20, 340);

  const soldDateText = formatEnglishDate(itemDoc.soldAt || itemDoc.createdAt);
  const shortId = String(itemDoc.itemId || '').slice(0, 12);
  const leagueName = itemDoc.league || 'Path of Exile 2';

  const pricePillWidth = Math.max(138, priceText.length * 11.5 + 34);
  const pricePillX = CARD_WIDTH - PADDING - pricePillWidth;

  const statusPillWidth = statusText.length * 8.5 + 24;
  const rarityText = String(itemDoc.rarity || 'Normal').toUpperCase();
  const rarityPillX = PADDING + statusPillWidth + 8;
  const rarityPillWidth = rarityText.length * 8.2 + 22;
  const ilvlPillX = rarityPillX + rarityPillWidth + 8;

  const iconContent = iconDataUri
    ? `<image href="${iconDataUri}" x="${PADDING + 14}" y="${bodyTopY + 14}" width="${artBoxSize - 28}" height="${artBoxSize - 28}" preserveAspectRatio="xMidYMid meet" />`
    : `<text x="${PADDING + artBoxSize / 2}" y="${bodyTopY + artBoxSize / 2 + 6}" text-anchor="middle" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="14" fill="#64748b">NO ICON</text>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${cardHeight}" viewBox="0 0 ${CARD_WIDTH} ${cardHeight}">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#11141c" />
      <stop offset="100%" stop-color="#0a0c12" />
    </linearGradient>
    <linearGradient id="headerGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${theme.headerTop}" />
      <stop offset="100%" stop-color="${theme.headerBottom}" />
    </linearGradient>
    <radialGradient id="iconGlow" cx="50%" cy="50%" r="55%">
      <stop offset="0%" stop-color="${theme.glow}" stop-opacity="0.28" />
      <stop offset="100%" stop-color="#090b10" stop-opacity="0" />
    </radialGradient>
    <clipPath id="cardClip">
      <rect x="2" y="2" width="${CARD_WIDTH - 4}" height="${cardHeight - 4}" rx="14" ry="14" />
    </clipPath>
  </defs>

  <rect x="2" y="2" width="${CARD_WIDTH - 4}" height="${cardHeight - 4}" rx="14" ry="14" fill="url(#bgGrad)" stroke="${theme.border}" stroke-width="2" />

  <g clip-path="url(#cardClip)">
    <rect x="2" y="2" width="${CARD_WIDTH - 4}" height="${headerHeight}" fill="url(#headerGrad)" />
    <line x1="2" y1="${headerHeight + 2}" x2="${CARD_WIDTH - 2}" y2="${headerHeight + 2}" stroke="${theme.border}" stroke-opacity="0.7" stroke-width="1.5" />

    <rect x="${PADDING}" y="14" width="${statusPillWidth}" height="22" rx="6" fill="#123824" stroke="#22c55e" stroke-width="1" />
    <text x="${PADDING + statusPillWidth / 2}" y="29" text-anchor="middle" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="11.5" font-weight="700" fill="#86efac">${escapeXml(statusText)}</text>

    <rect x="${rarityPillX}" y="14" width="${rarityPillWidth}" height="22" rx="6" fill="${theme.badgeBg}" stroke="${theme.border}" stroke-opacity="0.6" stroke-width="1" />
    <text x="${rarityPillX + rarityPillWidth / 2}" y="29" text-anchor="middle" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="11.5" font-weight="700" fill="${theme.badgeText}">${escapeXml(rarityText)}</text>

    ${
      itemDoc.ilvl
        ? `<rect x="${ilvlPillX}" y="14" width="68" height="22" rx="6" fill="#1e2430" stroke="#475569" stroke-width="1" />
           <text x="${ilvlPillX + 34}" y="29" text-anchor="middle" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="11.5" font-weight="600" fill="#cbd5e1">iLvl ${itemDoc.ilvl}</text>`
        : ''
    }

    <text x="${PADDING}" y="68" font-family="Georgia, Liberation Serif, DejaVu Serif, serif" font-size="25" font-weight="700" fill="${theme.title}">${escapeXml(primaryTitle.slice(0, 38))}</text>
    ${
      secondaryTitle
        ? `<text x="${PADDING}" y="92" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="15.5" font-weight="600" fill="${theme.subtitle}">${escapeXml(secondaryTitle.slice(0, 48))}</text>`
        : ''
    }

    <rect x="${pricePillX}" y="${Math.round((headerHeight - 44) / 2) + 2}" width="${pricePillWidth}" height="44" rx="10" fill="${currencyStyle.bg}" stroke="${currencyStyle.border}" stroke-width="1.5" />
    <text x="${pricePillX + pricePillWidth / 2}" y="${Math.round((headerHeight - 44) / 2) + 30}" text-anchor="middle" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" fill="${currencyStyle.text}">${escapeXml(priceText)}</text>

    <rect x="${PADDING}" y="${bodyTopY}" width="${artBoxSize}" height="${artBoxSize}" rx="12" fill="#090b10" stroke="${theme.border}" stroke-opacity="0.55" stroke-width="1.5" />
    <rect x="${PADDING + 1}" y="${bodyTopY + 1}" width="${artBoxSize - 2}" height="${artBoxSize - 2}" rx="11" fill="url(#iconGlow)" />
    ${iconContent}

    <text x="${PADDING}" y="${bodyTopY + artBoxSize + 24}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="12.5" font-weight="600" fill="#cbd5e1">${escapeXml(leagueName.slice(0, 28))}</text>
    <text x="${PADDING}" y="${bodyTopY + artBoxSize + 44}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="12" fill="#94a3b8">Sold: <tspan fill="#e2e8f0">${escapeXml(soldDateText)}</tspan></text>
    <text x="${PADDING}" y="${bodyTopY + artBoxSize + 64}" font-family="Consolas, DejaVu Sans Mono, Liberation Mono, monospace" font-size="11.5" fill="#64748b">ID: #${escapeXml(shortId)}</text>

    <line x1="${PADDING + LEFT_COL_WIDTH + Math.floor(COL_GAP / 2)}" y1="${bodyTopY}" x2="${PADDING + LEFT_COL_WIDTH + Math.floor(COL_GAP / 2)}" y2="${cardHeight - 20}" stroke="#334155" stroke-opacity="0.45" stroke-width="1" />

    ${rightElements.join('\n    ')}
  </g>
</svg>`;
}

export async function renderPoeItemCardAttachment(
  itemDoc,
  { iconBuffer = null, iconMime = 'image/png', badgeLabel = 'SOLD' } = {}
) {
  const iconDataUri =
    iconBuffer && iconBuffer.length > 0
      ? `data:${iconMime};base64,${iconBuffer.toString('base64')}`
      : null;

  const svg = buildPoeCardSvg(itemDoc, { iconDataUri, badgeLabel });

  const resvg = new Resvg(svg, {
    fitTo: {
      mode: 'width',
      value: CARD_WIDTH * 2,
    },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'DejaVu Sans',
    },
  });

  const pngBuffer = resvg.render().asPng();
  const safeId = String(itemDoc.itemId || 'item').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'item';
  const fileName = `poe2-card-${safeId}.png`;
  const attachment = new AttachmentBuilder(pngBuffer, { name: fileName });

  return { attachment, fileName, pngBuffer };
}
