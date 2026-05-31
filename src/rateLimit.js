const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;
const buckets = new Map();

export function checkAndConsume(userId, nowMs = Date.now()) {
  const wStart = nowMs - WINDOW_MS;
  const history = buckets.get(userId) || [];

  // Filter timestamps to only keep those within the sliding window
  const validHistory = history.filter((ts) => ts > wStart);

  if (validHistory.length < RATE) {
    validHistory.push(nowMs);
    buckets.set(userId, validHistory);
    const remaining = RATE - validHistory.length;
    const resetMs = validHistory[0] + WINDOW_MS;
    return { ok: true, remaining, resetMs };
  } else {
    buckets.set(userId, validHistory);
    const remaining = 0;
    const resetMs = validHistory[0] + WINDOW_MS;
    return { ok: false, remaining, resetMs };
  }
}
