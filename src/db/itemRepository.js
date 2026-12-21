import { getItemsCollection } from './mongo.js';

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function countSoldItems() {
  return getItemsCollection().countDocuments({ status: 'sold' });
}

/**
 * Sync sold items from PoE 2 Trade History API into MongoDB.
 * - New itemId: inserted with status = "sold".
 * - seedWithoutNotify = true (initial DB seed): marks notifiedAt so old history is not spammed to Discord.
 */
export async function syncSoldItemsFromHistory(parsedEntries, { seedWithoutNotify = false } = {}) {
  const col = getItemsCollection();
  if (!Array.isArray(parsedEntries) || parsedEntries.length === 0) {
    return { newlySold: [], totalProcessed: 0, seeded: seedWithoutNotify };
  }

  const ids = parsedEntries.map((e) => e.itemId).filter(Boolean);
  const existingDocs = await col
    .find({ itemId: { $in: ids } }, { projection: { itemId: 1, status: 1 } })
    .toArray();

  const existingById = new Map(existingDocs.map((doc) => [doc.itemId, doc]));
  const now = new Date();
  const newlySold = [];

  for (const entry of parsedEntries) {
    if (!entry.itemId) continue;

    const existing = existingById.get(entry.itemId);
    if (existing?.status === 'sold') {
      continue;
    }

    const soldAt =
      entry.soldAt instanceof Date && !Number.isNaN(entry.soldAt.getTime()) ? entry.soldAt : now;

    if (!existing) {
      const doc = {
        ...entry,
        status: 'sold',
        soldAt,
        notifiedAt: seedWithoutNotify ? now : null,
        notifiedMessageId: null,
        source: 'poe_history_api',
        createdAt: now,
        updatedAt: now,
      };
      await col.insertOne(doc);
      if (!seedWithoutNotify) {
        newlySold.push(doc);
      }
    } else {
      const updateFields = {
        ...entry,
        status: 'sold',
        soldAt,
        notifiedAt: seedWithoutNotify ? now : null,
        source: 'poe_history_api',
        updatedAt: now,
      };
      await col.updateOne({ itemId: entry.itemId }, { $set: updateFields });
      if (!seedWithoutNotify) {
        newlySold.push(updateFields);
      }
    }
  }

  newlySold.sort((a, b) => new Date(a.soldAt).getTime() - new Date(b.soldAt).getTime());

  return {
    newlySold,
    totalProcessed: parsedEntries.length,
    seeded: seedWithoutNotify,
  };
}

export async function markItemNotified(itemId, messageId = null) {
  await getItemsCollection().updateOne(
    { itemId },
    {
      $set: {
        notifiedAt: new Date(),
        notifiedMessageId: messageId,
        updatedAt: new Date(),
      },
    }
  );
}

export async function getUnnotifiedSoldItems(limit = 10) {
  return getItemsCollection()
    .find({ status: 'sold', notifiedAt: null })
    .sort({ soldAt: 1 })
    .limit(limit)
    .toArray();
}

export async function getLatestSoldItem() {
  return getItemsCollection().findOne({ status: 'sold' }, { sort: { soldAt: -1 } });
}

export async function querySoldHistory({ limit = 10, search = null } = {}) {
  const filter = { status: 'sold' };

  if (search) {
    const regex = new RegExp(escapeRegex(search.trim()), 'i');
    filter.$or = [
      { displayName: regex },
      { name: regex },
      { typeLine: regex },
      { baseType: regex },
      { rarity: regex },
      { 'price.currency': regex },
      { itemId: regex },
    ];
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 20);

  const [items, totalCount] = await Promise.all([
    getItemsCollection().find(filter).sort({ soldAt: -1, updatedAt: -1 }).limit(safeLimit).toArray(),
    getItemsCollection().countDocuments(filter),
  ]);

  return { items, totalCount };
}
