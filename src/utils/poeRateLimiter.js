const KNOWN_RULES = ['Account', 'Ip', 'Client'];

function parseTriplets(headerValue) {
  if (!headerValue) return [];
  return String(headerValue)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [a, b, c] = part.split(':').map((n) => Number.parseInt(n.trim(), 10));
      if ([a, b, c].some((n) => Number.isNaN(n))) return null;
      return [a, b, c];
    })
    .filter(Boolean);
}

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

export function formatPeriodLabel(seconds) {
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

/**
 * Đọc các header rate-limit của Path of Exile:
 * - X-Rate-Limit-Policy
 * - X-Rate-Limit-Rules (VD: "Account" hoặc "Account,Ip")
 * - X-Rate-Limit-<Rule>       (VD: "5:60:60,10:600:120,15:10800:3600")
 * - X-Rate-Limit-<Rule>-State (VD: "1:60:0,2:600:0,14:10800:0")
 * - Retry-After (nếu HTTP 429)
 */
export function parsePoeRateLimitHeaders(headers) {
  const policy = getHeader(headers, 'x-rate-limit-policy') || null;
  const rulesHeader = getHeader(headers, 'x-rate-limit-rules');
  const retryAfterRaw = Number.parseInt(getHeader(headers, 'retry-after') || '', 10);
  const retryAfterSeconds =
    Number.isFinite(retryAfterRaw) && retryAfterRaw > 0 ? retryAfterRaw : 0;

  const ruleNames = rulesHeader
    ? rulesHeader
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean)
    : KNOWN_RULES;

  const buckets = [];
  const rawHeaders = {};

  for (const rule of ruleNames) {
    const limitHeader = getHeader(headers, `x-rate-limit-${rule.toLowerCase()}`);
    const stateHeader = getHeader(headers, `x-rate-limit-${rule.toLowerCase()}-state`);
    if (!limitHeader && !stateHeader) continue;

    rawHeaders[rule] = {
      limit: limitHeader || null,
      state: stateHeader || null,
    };

    const limits = parseTriplets(limitHeader);
    const states = parseTriplets(stateHeader);

    limits.forEach(([maxHits, periodSeconds, penaltySeconds], idx) => {
      const matchedState =
        states.find(([, sPeriod]) => sPeriod === periodSeconds) || states[idx] || [0, periodSeconds, 0];
      const [currentHits, , activePenaltySeconds] = matchedState;
      const remaining = Math.max(0, maxHits - currentHits);

      buckets.push({
        rule,
        currentHits,
        maxHits,
        remaining,
        periodSeconds,
        penaltySeconds,
        activePenaltySeconds,
      });
    });
  }

  return {
    policy,
    rules: [...new Set(buckets.map((b) => b.rule))],
    buckets,
    retryAfterSeconds,
    rawHeaders,
    capturedAt: new Date(),
  };
}

/**
 * Tính thời gian chờ an toàn (giây) dựa trên X-Rate-Limit-* để KHÔNG bao giờ chạm ngưỡng phạt.
 * - Luôn tôn trọng `activePenaltySeconds` và `retryAfterSeconds`.
 * - Luôn giữ đệm tối thiểu 1 slot (VD: 14/15 trong 10800s -> tăng thời gian chờ để tránh chạm 15/15 bị phạt 3600s).
 * - Tính khoảng cách bền vững tối thiểu = ceil(periodSeconds / max(maxHits - 1, 1))
 *   (VD: 15:10800 -> 10800/14 ≈ 772s ~ 13 phút, kết hợp với baseIntervalSeconds 900s = 15 phút).
 */
export function computeSafeDelaySeconds(rateLimitInfo, baseIntervalSeconds = 900) {
  let recommendedDelay = Math.max(60, Number(baseIntervalSeconds) || 900);
  const reasons = [];

  if (!rateLimitInfo) {
    return { delaySeconds: recommendedDelay, reasons, isDangerZone: false };
  }

  let isDangerZone = false;

  if (rateLimitInfo.retryAfterSeconds > 0) {
    const retryWait = rateLimitInfo.retryAfterSeconds + 5;
    if (retryWait > recommendedDelay) {
      recommendedDelay = retryWait;
    }
    isDangerZone = true;
    reasons.push(`Retry-After ${rateLimitInfo.retryAfterSeconds}s`);
  }

  for (const b of rateLimitInfo.buckets || []) {
    // 1. Đang bị phạt trực tiếp từ server
    if (b.activePenaltySeconds > 0) {
      const penaltyWait = b.activePenaltySeconds + 5;
      if (penaltyWait > recommendedDelay) {
        recommendedDelay = penaltyWait;
      }
      isDangerZone = true;
      reasons.push(
        `${b.rule} đang bị phạt ${b.activePenaltySeconds}s (${b.currentHits}/${b.maxHits} trong ${formatPeriodLabel(b.periodSeconds)})`
      );
      continue;
    }

    // 2. Khoảng cách trung bình bền vững để không bao giờ vượt hạn mức cửa sổ
    const effectiveCap = Math.max(b.maxHits - 1, 1);
    const sustainableSpacing = Math.ceil(b.periodSeconds / effectiveCap);
    if (sustainableSpacing > recommendedDelay) {
      recommendedDelay = sustainableSpacing;
      reasons.push(
        `${b.rule} giãn nhịp bền vững ${sustainableSpacing}s cho giới hạn ${b.maxHits}/${formatPeriodLabel(b.periodSeconds)}`
      );
    }

    // 3. Vùng nguy hiểm: đã dùng hết (remaining === 0) hoặc chỉ còn đúng 1 slot đệm (remaining === 1)
    if (b.remaining === 0) {
      // Hết sạch quota (VD: 15/15 trong 3h): chờ ít nhất 20 phút hoặc 1 slot + 300s để cửa sổ cũ kịp nhả
      const slotResetWait = Math.ceil(b.periodSeconds / Math.max(b.maxHits, 1)) + 300;
      const safeWait = Math.max(recommendedDelay, slotResetWait);
      recommendedDelay = safeWait;
      isDangerZone = true;
      reasons.push(
        `${b.rule} đã chạm trần ${b.currentHits}/${b.maxHits} (${formatPeriodLabel(b.periodSeconds)}) — tạm dừng ${safeWait}s để tránh phạt ${b.penaltySeconds}s`
      );
    } else if (b.remaining === 1) {
      // Còn đúng 1 slot (VD: 14/15 trong 3h): giữ đệm an toàn, chờ ít nhất max(base, 1 slot + 180s)
      const bufferWait = Math.ceil(b.periodSeconds / Math.max(b.maxHits, 1)) + 180;
      const safeWait = Math.max(recommendedDelay, bufferWait);
      recommendedDelay = safeWait;
      isDangerZone = true;
      reasons.push(
        `${b.rule} sắp chạm trần ${b.currentHits}/${b.maxHits} (${formatPeriodLabel(b.periodSeconds)}) — giữ đệm an toàn ${safeWait}s`
      );
    }
  }

  return {
    delaySeconds: recommendedDelay,
    reasons,
    isDangerZone,
  };
}

/**
 * Format trạng thái rate-limit gọn đẹp để log ra console và hiển thị trong /notify status.
 */
export function formatRateLimitSummary(rateLimitInfo) {
  if (!rateLimitInfo || !Array.isArray(rateLimitInfo.buckets) || rateLimitInfo.buckets.length === 0) {
    return '_No X-Rate-Limit header received yet_';
  }

  const grouped = new Map();
  for (const b of rateLimitInfo.buckets) {
    if (!grouped.has(b.rule)) grouped.set(b.rule, []);
    const warn = b.activePenaltySeconds > 0 ? ` ⛔ penalty ${b.activePenaltySeconds}s` : b.remaining <= 1 ? ' ⚠️' : '';
    grouped
      .get(b.rule)
      .push(`\`${b.currentHits}/${b.maxHits}\` (${formatPeriodLabel(b.periodSeconds)})${warn}`);
  }

  return [...grouped.entries()]
    .map(([rule, parts]) => `**${rule}:** ${parts.join(' • ')}`)
    .join('\n');
}
