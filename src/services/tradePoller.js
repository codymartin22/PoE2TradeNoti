import { env } from '../config/env.js';
import {
  getBotConfig,
  getRateLimitState,
  saveRateLimitState,
} from '../db/configRepository.js';
import {
  countSoldItems,
  getUnnotifiedSoldItems,
  markItemNotified,
  syncSoldItemsFromHistory,
} from '../db/itemRepository.js';
import {
  fetchPoeTradeHistory,
  RateLimitError,
} from './poeApiClient.js';
import { sendSoldItemNotification } from './notifier.js';
import {
  computeSafeDelaySeconds,
  formatPeriodLabel,
} from '../utils/poeRateLimiter.js';

const DELAY_BETWEEN_MESSAGES_MS = 1_100;

let loopActive = false;
let isSyncing = false;
let timer = null;

const state = {
  lastSyncAt: null,
  nextSyncAt: null,
  lastError: null,
  lastRateLimit: null,
  lastRateLimitReasons: [],
  isRateLimitDanger: false,
  totalCycles: 0,
  totalNotifiedSinceBoot: 0,
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatInterval(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s >= 3600) {
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  if (s >= 60) {
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  }
  return `${s}s`;
}

export function getPollerStatus() {
  return {
    loopActive,
    isSyncing,
    intervalSeconds: env.pollIntervalSeconds,
    intervalLabel: formatInterval(env.pollIntervalSeconds),
    ...state,
  };
}

function logRateLimitBuckets(rateLimitInfo, safePlan) {
  if (!rateLimitInfo?.buckets?.length) return;

  const summary = rateLimitInfo.buckets
    .map((b) => `${b.rule}[${b.currentHits}/${b.maxHits}/${formatPeriodLabel(b.periodSeconds)}]`)
    .join(', ');

  console.log(`[RateLimit] ${summary} -> next poll in ${formatInterval(safePlan.delaySeconds)}`);

  if (safePlan.reasons.length > 0) {
    console.warn(`[RateLimit] Quota guard: ${safePlan.reasons.join(' | ')}`);
  }
}

async function recordRateLimitPlan(rateLimitInfo) {
  const safePlan = computeSafeDelaySeconds(rateLimitInfo, env.pollIntervalSeconds);
  const nextAllowedAt = new Date(Date.now() + safePlan.delaySeconds * 1000);

  state.lastRateLimit = rateLimitInfo;
  state.lastRateLimitReasons = safePlan.reasons;
  state.isRateLimitDanger = safePlan.isDangerZone;

  logRateLimitBuckets(rateLimitInfo, safePlan);

  await saveRateLimitState({
    rateLimitInfo,
    nextAllowedAt,
    delaySeconds: safePlan.delaySeconds,
    reasons: safePlan.reasons,
    isDangerZone: safePlan.isDangerZone,
  }).catch((err) => {
    console.warn('[RateLimit] Failed to persist rate-limit state:', err.message);
  });

  return { safePlan, nextAllowedAt };
}

export async function checkRateLimitAllowance() {
  const saved = await getRateLimitState();
  if (!saved) return { allowed: true, saved: null };

  if (saved.rateLimitInfo && !state.lastRateLimit) {
    state.lastRateLimit = saved.rateLimitInfo;
    state.lastRateLimitReasons = saved.reasons;
    state.isRateLimitDanger = saved.isDangerZone;
  }

  const now = Date.now();
  const nextAllowedMs = saved.nextAllowedAt ? saved.nextAllowedAt.getTime() : 0;

  if (nextAllowedMs > now) {
    return {
      allowed: false,
      remainingSeconds: Math.ceil((nextAllowedMs - now) / 1000),
      nextAllowedAt: saved.nextAllowedAt,
      reasons: saved.reasons.length ? saved.reasons : ['Waiting for persisted rate-limit cooldown'],
      rateLimitInfo: saved.rateLimitInfo,
    };
  }

  return { allowed: true, saved };
}

export async function syncAndNotifyOnce(client, { seedIfEmpty = env.seedOnFirstRun } = {}) {
  if (isSyncing) {
    return { status: 'skipped_busy', nextDelaySeconds: env.pollIntervalSeconds };
  }

  isSyncing = true;
  try {
    const config = await getBotConfig();

    if (!config.enabled) {
      return { status: 'paused', nextDelaySeconds: env.pollIntervalSeconds };
    }

    const allowance = await checkRateLimitAllowance();
    if (!allowance.allowed) {
      return {
        status: 'rate_limit_cooldown',
        remainingSeconds: allowance.remainingSeconds,
        nextAllowedAt: allowance.nextAllowedAt,
        reasons: allowance.reasons,
        rateLimitInfo: allowance.rateLimitInfo,
        nextDelaySeconds: allowance.remainingSeconds,
      };
    }

    const { entries: historyEntries, rateLimit } = await fetchPoeTradeHistory();
    const { safePlan } = await recordRateLimitPlan(rateLimit);

    const existingSoldCount = await countSoldItems();
    const shouldSeed = seedIfEmpty && existingSoldCount === 0;

    const syncResult = await syncSoldItemsFromHistory(historyEntries, {
      seedWithoutNotify: shouldSeed,
    });

    state.lastSyncAt = new Date();
    state.lastError = null;
    state.totalCycles += 1;

    if (shouldSeed) {
      console.log(
        `[Poller] Initial seed saved ${syncResult.totalProcessed} sold items into MongoDB (notifications skipped).`
      );
      return {
        status: 'seeded',
        totalFetched: historyEntries.length,
        newlySoldCount: 0,
        notifiedCount: 0,
        seeded: true,
        rateLimit,
        nextDelaySeconds: safePlan.delaySeconds,
      };
    }

    const pendingItems = await getUnnotifiedSoldItems(env.maxNotificationsPerPoll);
    if (pendingItems.length === 0) {
      return {
        status: 'no_new_items',
        totalFetched: historyEntries.length,
        newlySoldCount: syncResult.newlySold.length,
        notifiedCount: 0,
        seeded: false,
        rateLimit,
        nextDelaySeconds: safePlan.delaySeconds,
      };
    }

    if (!config.channelId) {
      console.warn(
        `[Poller] Found ${pendingItems.length} newly sold item(s) but no Discord channel is configured. Run /notify setup.`
      );
      return {
        status: 'no_channel',
        totalFetched: historyEntries.length,
        newlySoldCount: pendingItems.length,
        notifiedCount: 0,
        seeded: false,
        rateLimit,
        nextDelaySeconds: safePlan.delaySeconds,
      };
    }

    let notifiedCount = 0;
    for (const itemDoc of pendingItems) {
      const result = await sendSoldItemNotification(client, {
        channelId: config.channelId,
        userIds: config.userIds,
        roleIds: config.roleIds,
        itemDoc,
      });

      await markItemNotified(itemDoc.itemId, result.messageId);
      notifiedCount += 1;
      state.totalNotifiedSinceBoot += 1;

      if (notifiedCount < pendingItems.length) {
        await sleep(DELAY_BETWEEN_MESSAGES_MS);
      }
    }

    console.log(`[Poller] Notified ${notifiedCount} newly sold item(s) in channel ${config.channelId}.`);

    return {
      status: 'notified',
      totalFetched: historyEntries.length,
      newlySoldCount: syncResult.newlySold.length,
      notifiedCount,
      seeded: false,
      rateLimit,
      nextDelaySeconds: safePlan.delaySeconds,
    };
  } catch (error) {
    state.lastError = error.message;
    if (error.rateLimit) {
      const { safePlan } = await recordRateLimitPlan(error.rateLimit);
      error.safeDelaySeconds = safePlan.delaySeconds;
    }
    throw error;
  } finally {
    isSyncing = false;
  }
}

export async function startContinuousPolling(client) {
  if (loopActive) return;
  loopActive = true;

  const scheduleNext = (delaySeconds) => {
    if (!loopActive) return;
    const ms = Math.max(delaySeconds, 5) * 1000;
    state.nextSyncAt = new Date(Date.now() + ms);
    timer = setTimeout(runTick, ms);
  };

  const runTick = async () => {
    if (!loopActive) return;

    let nextDelay = env.pollIntervalSeconds;
    try {
      const result = await syncAndNotifyOnce(client);
      if (result?.nextDelaySeconds) {
        nextDelay = result.nextDelaySeconds;
      }
      if (result?.status === 'rate_limit_cooldown') {
        console.warn(
          `[Poller] Rate-limit cooldown active (${result.reasons.join(' | ')}), retrying in ${formatInterval(nextDelay)}.`
        );
      }
    } catch (error) {
      if (error instanceof RateLimitError) {
        nextDelay = Math.max(
          error.safeDelaySeconds || 0,
          error.retryAfterSeconds || 0,
          env.pollIntervalSeconds
        );
        console.warn(`[Poller] ${error.message} (waiting ${formatInterval(nextDelay)})`);
      } else {
        nextDelay = Math.max(error.safeDelaySeconds || 0, env.pollIntervalSeconds);
        console.error(
          `[Poller] Poll error: ${error.message} (retrying in ${formatInterval(nextDelay)})`
        );
      }
    }

    scheduleNext(nextDelay);
  };

  let initialDelay = 2;
  try {
    const allowance = await checkRateLimitAllowance();
    if (!allowance.allowed && allowance.remainingSeconds > 0) {
      initialDelay = allowance.remainingSeconds;
      console.log(
        `[Poller] Respecting persisted MongoDB rate-limit cooldown — first poll in ${formatInterval(initialDelay)}.`
      );
    }
  } catch (error) {
    console.warn('[Poller] Could not load persisted rate-limit state:', error.message);
  }

  console.log(
    `[Poller] Polling every ${formatInterval(env.pollIntervalSeconds)} (${env.pollIntervalSeconds}s) (SEED_ON_FIRST_RUN=${env.seedOnFirstRun}).`
  );

  scheduleNext(initialDelay);
}

export function stopContinuousPolling() {
  loopActive = false;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  state.nextSyncAt = null;
}
