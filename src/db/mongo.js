import dns from 'node:dns';
import { MongoClient, ServerApiVersion } from 'mongodb';
import { env } from '../config/env.js';

let client = null;
let db = null;

function isSrvUri(uri) {
  return String(uri || '').trim().toLowerCase().startsWith('mongodb+srv://');
}

function isSrvDnsError(error) {
  return /querySrv|queryTxt|ECONNREFUSED|ETIMEOUT|ESERVFAIL/i.test(error?.message || '');
}

function resolveDatabaseName(uri, configuredDbName) {
  if (configuredDbName) return configuredDbName;

  try {
    const parsed = new URL(uri);
    const pathDb = parsed.pathname.replace(/^\/+/, '').trim();
    if (pathDb) return decodeURIComponent(pathDb);
  } catch {
    // Fallback below
  }

  return 'poe2_trade';
}

function buildClientOptions(srv) {
  const options = {
    serverSelectionTimeoutMS: 15_000,
    connectTimeoutMS: 15_000,
    maxPoolSize: 10,
    retryWrites: true,
    w: 'majority',
  };

  if (srv) {
    options.serverApi = {
      version: ServerApiVersion.v1,
      strict: true,
      deprecationErrors: true,
    };
  }

  return options;
}

async function openAndVerify(uri, dbName, srv) {
  const nextClient = new MongoClient(uri, buildClientOptions(srv));
  try {
    await nextClient.connect();
    const nextDb = nextClient.db(dbName);
    await nextDb.command({ ping: 1 });
    await ensureIndexes(nextDb);
    return { nextClient, nextDb };
  } catch (error) {
    await nextClient.close().catch(() => {});
    throw error;
  }
}

export async function connectMongo() {
  if (db) return db;

  const uri = env.mongodbUri;
  const srv = isSrvUri(uri);
  const dbName = resolveDatabaseName(uri, env.mongodbDbName);

  // Nếu người dùng cấu hình sẵn MONGODB_DNS_SERVERS trong .env thì áp dụng luôn trước khi resolve SRV
  if (srv && env.mongodbDnsServers.length > 0) {
    dns.setServers(env.mongodbDnsServers);
  }

  try {
    const { nextClient, nextDb } = await openAndVerify(uri, dbName, srv);
    client = nextClient;
    db = nextDb;
    console.log(
      `[MongoDB] Connected (${srv ? 'Atlas SRV' : 'Standard'}) to database "${dbName}".`
    );
    return db;
  } catch (error) {
    // Tự động fallback sang DNS công khai (1.1.1.1 / 8.8.8.8) khi Windows/ISP từ chối querySrv
    if (srv && isSrvDnsError(error) && env.mongodbDnsServers.length === 0) {
      const fallbackServers = ['1.1.1.1', '8.8.8.8'];
      console.warn(
        `[MongoDB] System DNS refused SRV lookup (${error.message}). Retrying with public DNS (${fallbackServers.join(', ')})...`
      );
      dns.setServers(fallbackServers);

      const { nextClient, nextDb } = await openAndVerify(uri, dbName, srv);
      client = nextClient;
      db = nextDb;
      console.log(
        `[MongoDB] Connected (Atlas SRV via public DNS) to database "${dbName}".`
      );
      return db;
    }

    throw error;
  }
}

async function ensureIndexes(database) {
  const items = database.collection('trade_items');
  await Promise.all([
    items.createIndex({ itemId: 1 }, { unique: true }),
    items.createIndex({ status: 1, soldAt: -1 }),
    items.createIndex({ status: 1, notifiedAt: 1 }),
    items.createIndex({ 'price.currency': 1, status: 1 }),
    items.createIndex({ displayName: 1 }),
  ]);
}

export function getDb() {
  if (!db) {
    throw new Error('MongoDB is not connected. Call connectMongo() first.');
  }
  return db;
}

export function getItemsCollection() {
  return getDb().collection('trade_items');
}

export function getConfigCollection() {
  return getDb().collection('bot_config');
}

export function isMongoConnected() {
  return Boolean(db);
}

export async function closeMongo() {
  if (client) {
    await client.close();
    client = null;
    db = null;
    console.log('[MongoDB] Connection closed.');
  }
}
