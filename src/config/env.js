import 'dotenv/config';

function parseBool(value, defaultValue = true) {
  if (value === undefined || value === '') return defaultValue;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function parsePositiveInt(value, defaultValue, min = 1) {
  const num = Number.parseInt(String(value ?? ''), 10);
  if (Number.isNaN(num) || num < min) return defaultValue;
  return num;
}

export const env = {
  discordToken: process.env.DISCORD_TOKEN?.trim() || '',
  discordClientId: process.env.DISCORD_CLIENT_ID?.trim() || '',
  discordGuildId: process.env.DISCORD_GUILD_ID?.trim() || '',
  autoDeployCommands: parseBool(process.env.AUTO_DEPLOY_COMMANDS, true),
  defaultChannelId: process.env.DEFAULT_CHANNEL_ID?.trim() || '',

  mongodbUri: process.env.MONGODB_URI?.trim() || 'mongodb://127.0.0.1:27017',
  mongodbDbName: process.env.MONGODB_DB_NAME?.trim() || '',
  mongodbDnsServers: (process.env.MONGODB_DNS_SERVERS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  poeHistoryApiUrl:
    process.env.POE_HISTORY_API_URL?.trim() || process.env.API_URL?.trim() || '',
  apiMethod: (process.env.API_METHOD?.trim() || 'GET').toUpperCase(),
  poeCookie: process.env.POE_COOKIE?.trim() || '',
  apiAuthHeader: process.env.API_AUTH_HEADER?.trim() || 'Authorization',
  apiAuthValue: process.env.API_AUTH_VALUE?.trim() || '',
  apiUserAgent: process.env.API_USER_AGENT?.trim() || 'poe2-trade-discord-bot/2.0.0',

  pollIntervalSeconds: parsePositiveInt(
    process.env.POLL_INTERVAL_SECONDS,
    process.env.POLL_INTERVAL_MINUTES
      ? parsePositiveInt(process.env.POLL_INTERVAL_MINUTES, 15, 1) * 60
      : 900,
    60
  ),
  pollingEnabled: parseBool(process.env.POLLING_ENABLED, true),
  seedOnFirstRun: parseBool(process.env.SEED_ON_FIRST_RUN, true),
  maxNotificationsPerPoll: parsePositiveInt(process.env.MAX_NOTIFICATIONS_PER_POLL, 10, 1),

  ingestApiEnabled: parseBool(process.env.INGEST_API_ENABLED, false),
  ingestApiHost: process.env.INGEST_API_HOST?.trim() || '0.0.0.0',
  ingestApiPort: parsePositiveInt(process.env.INGEST_API_PORT, 3000, 1),
  ingestApiSecret: process.env.INGEST_API_SECRET?.trim() || '',

  embedImageMode:
    process.env.EMBED_IMAGE_MODE?.trim().toLowerCase() === 'thumbnail' ? 'thumbnail' : 'image',
  renderItemCard: parseBool(process.env.RENDER_ITEM_CARD, true),
  timezone: process.env.TIMEZONE?.trim() || 'Asia/Ho_Chi_Minh',
};

export function validateEnv({ requireToken = true, requireMongo = true } = {}) {
  const missing = [];
  if (requireToken && !env.discordToken) missing.push('DISCORD_TOKEN');
  if (!env.discordClientId) missing.push('DISCORD_CLIENT_ID');
  if (requireMongo && !env.mongodbUri) missing.push('MONGODB_URI');

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables in .env: ${missing.join(', ')}. Copy .env.example to .env and fill them in.`
    );
  }
}
