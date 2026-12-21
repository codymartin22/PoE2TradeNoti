import crypto from 'node:crypto';
import http from 'node:http';
import { env } from '../config/env.js';
import { getBotConfig } from '../db/configRepository.js';
import {
  countSoldItems,
  getUnnotifiedSoldItems,
  markItemNotified,
  syncSoldItemsFromHistory,
} from '../db/itemRepository.js';
import { isMongoConnected } from '../db/mongo.js';
import { parsePoeTradeEntry } from '../utils/poeFormatter.js';
import { sendSoldItemNotification } from './notifier.js';

const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5MB
const DELAY_BETWEEN_MESSAGES_MS = 1_100;

let server = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function isAuthorized(req) {
  const secret = env.ingestApiSecret;
  if (!secret) return false;

  const authHeader = req.headers.authorization || '';
  const apiKeyHeader = req.headers['x-api-key'] || '';

  let provided = '';
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    provided = authHeader.slice(7).trim();
  } else if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim()) {
    provided = apiKeyHeader.trim();
  }

  if (!provided) return false;

  const expectedBuf = Buffer.from(secret, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Payload too large (max 5MB)'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
          resolve({});
          return;
        }
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

function extractRawEntries(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.result)) return body.result;
  if (Array.isArray(body?.items)) return body.items;
  return null;
}

/**
 * Xử lý ingest mảng PoE 2 trade history vào MongoDB và gửi thông báo Discord cho các món mới.
 */
export async function ingestTradePayload(discordClient, body, { notify = true } = {}) {
  const rawEntries = extractRawEntries(body);
  if (!rawEntries) {
    throw Object.assign(
      new Error('Expected JSON body with `result: [...]`, `items: [...]`, or a JSON array.'),
      { statusCode: 400 }
    );
  }

  const parsedEntries = rawEntries.map(parsePoeTradeEntry).filter(Boolean);
  const existingSoldCount = await countSoldItems();
  const seedWithoutNotify = !notify || (env.seedOnFirstRun && existingSoldCount === 0);

  const syncResult = await syncSoldItemsFromHistory(parsedEntries, {
    seedWithoutNotify,
  });

  let notifiedCount = 0;
  let channelConfigured = true;

  if (!seedWithoutNotify && discordClient?.isReady()) {
    const pendingItems = await getUnnotifiedSoldItems(env.maxNotificationsPerPoll);
    if (pendingItems.length > 0) {
      const config = await getBotConfig();
      if (!config.channelId) {
        channelConfigured = false;
      } else {
        for (const itemDoc of pendingItems) {
          const result = await sendSoldItemNotification(discordClient, {
            channelId: config.channelId,
            userIds: config.userIds,
            roleIds: config.roleIds,
            itemDoc,
          });
          await markItemNotified(itemDoc.itemId, result.messageId);
          notifiedCount += 1;

          if (notifiedCount < pendingItems.length) {
            await sleep(DELAY_BETWEEN_MESSAGES_MS);
          }
        }
      }
    }
  }

  return {
    ok: true,
    received: parsedEntries.length,
    newlyInserted: syncResult.newlySold.length,
    seeded: seedWithoutNotify,
    notified: notifiedCount,
    channelConfigured,
  };
}

export function startIngestServer(discordClient) {
  if (!env.ingestApiEnabled) {
    return null;
  }

  if (!env.ingestApiSecret || env.ingestApiSecret.length < 12) {
    throw new Error(
      'INGEST_API_ENABLED=true requires INGEST_API_SECRET (at least 12 characters) in .env.'
    );
  }

  if (server) return server;

  server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        mongoConnected: isMongoConnected(),
        botReady: Boolean(discordClient?.isReady()),
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/trade/ingest') {
      if (!isAuthorized(req)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        return;
      }

      try {
        const body = await readJsonBody(req);
        const notifyParam = url.searchParams.get('notify');
        const notify =
          notifyParam !== null
            ? !['0', 'false', 'no'].includes(notifyParam.toLowerCase())
            : body?.notify !== false;

        const summary = await ingestTradePayload(discordClient, body, { notify });
        console.log(
          `[IngestAPI] Received=${summary.received}, New=${summary.newlyInserted}, Notified=${summary.notified}, Seeded=${summary.seeded}`
        );
        sendJson(res, 200, summary);
      } catch (error) {
        const statusCode = error.statusCode || 500;
        console.error(`[IngestAPI] Error (${statusCode}):`, error.message);
        sendJson(res, statusCode, { ok: false, error: error.message });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not Found' });
  });

  server.listen(env.ingestApiPort, env.ingestApiHost, () => {
    console.log(
      `[IngestAPI] Listening on http://${env.ingestApiHost}:${env.ingestApiPort} (POST /api/trade/ingest, GET /health)`
    );
  });

  return server;
}

export async function stopIngestServer() {
  if (!server) return;
  const activeServer = server;
  server = null;
  activeServer.closeIdleConnections?.();
  await new Promise((resolve) => activeServer.close(() => resolve()));
  console.log('[IngestAPI] Server stopped.');
}
