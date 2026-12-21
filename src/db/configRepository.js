import { env } from '../config/env.js';
import { getConfigCollection } from './mongo.js';

const CONFIG_DOC_ID = 'default';
const RATE_LIMIT_DOC_ID = 'poe_rate_limit';

function defaultConfig() {
  return {
    _id: CONFIG_DOC_ID,
    channelId: env.defaultChannelId || null,
    userIds: [],
    roleIds: [],
    enabled: true,
    poeCookie: null,
    poeCookieUpdatedAt: null,
    updatedAt: new Date(),
  };
}

function normalizeConfig(doc) {
  const base = defaultConfig();
  if (!doc) return base;
  return {
    ...base,
    ...doc,
    channelId: doc.channelId || env.defaultChannelId || null,
    userIds: Array.isArray(doc.userIds) ? [...new Set(doc.userIds.filter(Boolean))] : [],
    roleIds: Array.isArray(doc.roleIds) ? [...new Set(doc.roleIds.filter(Boolean))] : [],
    enabled: doc.enabled !== undefined ? Boolean(doc.enabled) : true,
    poeCookie: typeof doc.poeCookie === 'string' && doc.poeCookie.trim() ? doc.poeCookie.trim() : null,
    poeCookieUpdatedAt: doc.poeCookieUpdatedAt ? new Date(doc.poeCookieUpdatedAt) : null,
  };
}

export async function getBotConfig() {
  const col = getConfigCollection();
  let doc = await col.findOne({ _id: CONFIG_DOC_ID });

  if (!doc) {
    doc = defaultConfig();
    await col.insertOne(doc);
  }

  return normalizeConfig(doc);
}

async function updateBotConfig(updater) {
  const current = await getBotConfig();
  const next = normalizeConfig(updater(current));
  next.updatedAt = new Date();

  const col = getConfigCollection();
  await col.replaceOne({ _id: CONFIG_DOC_ID }, next, { upsert: true });
  return next;
}

export function setNotificationChannel(channelId) {
  return updateBotConfig((cfg) => ({ ...cfg, channelId }));
}

export function addTagTargets({ userId = null, roleId = null }) {
  return updateBotConfig((cfg) => ({
    ...cfg,
    userIds: userId ? [...new Set([...cfg.userIds, userId])] : cfg.userIds,
    roleIds: roleId ? [...new Set([...cfg.roleIds, roleId])] : cfg.roleIds,
  }));
}

export function removeTagTargets({ userId = null, roleId = null }) {
  return updateBotConfig((cfg) => ({
    ...cfg,
    userIds: userId ? cfg.userIds.filter((id) => id !== userId) : cfg.userIds,
    roleIds: roleId ? cfg.roleIds.filter((id) => id !== roleId) : cfg.roleIds,
  }));
}

export function clearTagTargets() {
  return updateBotConfig((cfg) => ({
    ...cfg,
    userIds: [],
    roleIds: [],
  }));
}

export function setPollingEnabled(enabled) {
  return updateBotConfig((cfg) => ({ ...cfg, enabled: Boolean(enabled) }));
}

export function normalizePoeSessionCookie(rawInput) {
  const cleaned = String(rawInput || '').trim();
  if (!cleaned || /[\r\n]/.test(cleaned)) {
    throw new Error('Invalid POESESSID format.');
  }

  // Hỗ trợ nhập trực tiếp giá trị (0e45...) hoặc nguyên chuỗi cookie (POESESSID=0e45...)
  const match = cleaned.match(/POESESSID\s*=\s*([^;\s]+)/i);
  const token = match ? match[1].trim() : cleaned.replace(/^POESESSID=/i, '').trim();

  if (!token || token.length < 8 || /\s/.test(token)) {
    throw new Error('Invalid POESESSID value. Please paste the POESESSID token without spaces.');
  }

  return `POESESSID=${token}`;
}

export function setPoeSession(rawInput) {
  const normalizedCookie = normalizePoeSessionCookie(rawInput);
  return updateBotConfig((cfg) => ({
    ...cfg,
    poeCookie: normalizedCookie,
    poeCookieUpdatedAt: new Date(),
  }));
}

export async function getEffectivePoeCookie() {
  const config = await getBotConfig();
  if (config.poeCookie) {
    return {
      cookie: config.poeCookie,
      source: 'MongoDB',
      updatedAt: config.poeCookieUpdatedAt,
    };
  }
  if (env.poeCookie) {
    return {
      cookie: env.poeCookie,
      source: '.env',
      updatedAt: null,
    };
  }
  return {
    cookie: '',
    source: 'none',
    updatedAt: null,
  };
}

export async function getRateLimitState() {
  const col = getConfigCollection();
  const doc = await col.findOne({ _id: RATE_LIMIT_DOC_ID });
  if (!doc) return null;

  return {
    rateLimitInfo: doc.rateLimitInfo || null,
    nextAllowedAt: doc.nextAllowedAt ? new Date(doc.nextAllowedAt) : null,
    delaySeconds: doc.delaySeconds || null,
    reasons: Array.isArray(doc.reasons) ? doc.reasons : [],
    isDangerZone: Boolean(doc.isDangerZone),
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt) : null,
  };
}

export async function saveRateLimitState({
  rateLimitInfo = null,
  nextAllowedAt = null,
  delaySeconds = null,
  reasons = [],
  isDangerZone = false,
}) {
  const col = getConfigCollection();
  const now = new Date();
  const payload = {
    _id: RATE_LIMIT_DOC_ID,
    rateLimitInfo,
    nextAllowedAt: nextAllowedAt ? new Date(nextAllowedAt) : null,
    delaySeconds,
    reasons,
    isDangerZone: Boolean(isDangerZone),
    updatedAt: now,
  };

  await col.replaceOne({ _id: RATE_LIMIT_DOC_ID }, payload, { upsert: true });
  return payload;
}
