import { AttachmentBuilder } from 'discord.js';
import { env } from '../config/env.js';
import { getEffectivePoeCookie } from '../db/configRepository.js';
import { parsePoeTradeEntry } from '../utils/poeFormatter.js';
import { parsePoeRateLimitHeaders } from '../utils/poeRateLimiter.js';

const MAX_ATTACHMENT_BYTES = 24 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;

const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export class RateLimitError extends Error {
  constructor(message, retryAfterSeconds = 60, rateLimit = null) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
    this.rateLimit = rateLimit;
  }
}

function buildApiHeaders(targetUrl, poeCookie = '') {
  const headers = {
    Accept: 'application/json, text/plain, */*',
    'User-Agent': env.apiUserAgent,
    'X-Requested-With': 'XMLHttpRequest',
  };

  let isSameOrigin = true;
  if (env.poeHistoryApiUrl) {
    try {
      const apiOrigin = new URL(env.poeHistoryApiUrl).origin;
      const targetOrigin = new URL(targetUrl).origin;
      isSameOrigin = apiOrigin === targetOrigin;
      if (isSameOrigin) {
        headers.Referer = `${apiOrigin}/trade2`;
      }
    } catch {
      isSameOrigin = false;
    }
  }

  if (isSameOrigin) {
    if (poeCookie) {
      headers.Cookie = poeCookie;
    }
    if (env.apiAuthValue) {
      headers[env.apiAuthHeader] = env.apiAuthValue;
    }
  }

  return headers;
}

async function describeHttpError(response) {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const cfMitigated = response.headers.get('cf-mitigated') || '';
  const server = (response.headers.get('server') || '').toLowerCase();

  let bodyText = '';
  try {
    bodyText = (await response.text()).slice(0, 400);
  } catch {
    // ignore body read error
  }

  if (contentType.includes('application/json') && bodyText) {
    try {
      const parsed = JSON.parse(bodyText);
      const apiMsg = parsed?.error?.message || parsed?.message;
      if (apiMsg) {
        return `PoE API: ${apiMsg}`;
      }
    } catch {
      // fallback
    }
  }

  if (
    cfMitigated ||
    (server.includes('cloudflare') && contentType.includes('text/html')) ||
    /just a moment|attention required|cloudflare/i.test(bodyText)
  ) {
    return 'Blocked by Cloudflare (datacenter/VPS IP or anti-bot challenge)';
  }

  return bodyText ? bodyText.replace(/\s+/g, ' ').slice(0, 140) : response.statusText;
}

/**
 * Fetch sold items from PoE 2 Trade History API and parse X-Rate-Limit-* headers.
 * Reads the latest POESESSID dynamically (MongoDB override -> .env fallback).
 */
export async function fetchPoeTradeHistory() {
  if (!env.poeHistoryApiUrl) {
    throw new Error('POE_HISTORY_API_URL is not configured in .env');
  }

  const { cookie: activeCookie } = await getEffectivePoeCookie();

  const response = await fetch(env.poeHistoryApiUrl, {
    method: env.apiMethod,
    headers: buildApiHeaders(env.poeHistoryApiUrl, activeCookie),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const rateLimit = parsePoeRateLimitHeaders(response.headers);

  if (response.status === 401 || response.status === 403) {
    const detail = await describeHttpError(response);
    const error = new Error(`HTTP ${response.status} Forbidden (${detail})`);
    error.rateLimit = rateLimit;
    throw error;
  }

  if (response.status === 429) {
    const retryAfterSeconds =
      rateLimit.retryAfterSeconds > 0
        ? rateLimit.retryAfterSeconds
        : Math.max(60, ...(rateLimit.buckets || []).map((b) => b.activePenaltySeconds || 0));
    throw new RateLimitError(
      `API rate-limited (HTTP 429). Retry after ${retryAfterSeconds}s.`,
      retryAfterSeconds,
      rateLimit
    );
  }

  if (!response.ok) {
    const detail = await describeHttpError(response);
    const error = new Error(`API HTTP error ${response.status} (${detail})`);
    error.rateLimit = rateLimit;
    throw error;
  }

  const json = await response.json();
  const list = Array.isArray(json?.result)
    ? json.result
    : Array.isArray(json)
      ? json
      : [];

  return {
    entries: list.map(parsePoeTradeEntry).filter(Boolean),
    rateLimit,
  };
}

function resolveExtension(contentType, imageUrl) {
  const mime = (contentType || '').split(';')[0].trim().toLowerCase();
  if (MIME_TO_EXT[mime]) return MIME_TO_EXT[mime];

  try {
    const pathname = new URL(imageUrl).pathname.toLowerCase();
    const match = pathname.match(/\.(png|jpe?g|webp|gif)$/);
    if (match) return match[1] === 'jpeg' ? 'jpg' : match[1];
  } catch {
    // fallback
  }
  return 'png';
}

export async function downloadItemIconBuffer(iconUrl) {
  if (!iconUrl) return null;

  const response = await fetch(iconUrl, {
    method: 'GET',
    headers: {
      Accept: 'image/*,*/*;q=0.8',
      'User-Agent': env.apiUserAgent,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch icon (${response.status} ${response.statusText})`);
  }

  const contentType = (response.headers.get('content-type') || 'image/png').split(';')[0].trim();
  if (contentType && !contentType.toLowerCase().startsWith('image/')) {
    throw new Error(`Icon URL returned non-image Content-Type: ${contentType}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0) {
    throw new Error('Downloaded icon is empty');
  }
  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new Error('Downloaded icon exceeds Discord file size limit');
  }

  return {
    buffer,
    contentType: contentType || 'image/png',
    ext: resolveExtension(contentType, iconUrl),
  };
}

export async function downloadItemIconAttachment(iconUrl, itemId = 'item') {
  const downloaded = await downloadItemIconBuffer(iconUrl);
  if (!downloaded) return null;

  const safePrefix = String(itemId || 'item').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'item';
  const fileName = `poe2-${safePrefix}.${downloaded.ext}`;
  const attachment = new AttachmentBuilder(downloaded.buffer, { name: fileName });

  return { attachment, fileName, buffer: downloaded.buffer, contentType: downloaded.contentType };
}
