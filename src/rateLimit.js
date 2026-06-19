const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

/** @type {Map<string, number[]>} userId → sorted array of timestamps */
const buckets = new Map();

/**
 * Check whether the userId is within its rate limit. If allowed, the
 * current timestamp is recorded.
 *
 * @param {string} userId
 * @param {number} [nowMs=Date.now()]
 * @returns {{ ok: boolean, remaining: number, resetMs: number }}
 */
export function checkAndConsume(userId, nowMs = Date.now()) {
  const windowStart = nowMs - WINDOW_MS;

  // Get or create the timestamp log for this user
  let timestamps = buckets.get(userId);
  if (!timestamps) {
    timestamps = [];
    buckets.set(userId, timestamps);
  }

  // Prune expired entries (older than window start)
  while (timestamps.length > 0 && timestamps[0] <= windowStart) {
    timestamps.shift();
  }

  const ok = timestamps.length < RATE;

  if (ok) {
    timestamps.push(nowMs);
  }

  const remaining = Math.max(RATE - timestamps.length, 0);
  const resetMs = timestamps.length > 0 ? timestamps[0] + WINDOW_MS : nowMs + WINDOW_MS;

  return { ok, remaining, resetMs };
}

export function reset() {
  buckets.clear();
}
