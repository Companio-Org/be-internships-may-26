/**
 * Sliding-window-log rate limiter.
 *
 * Stores individual request timestamps per userId and counts how many
 * fall within the last WINDOW_MS.  This avoids the boundary-reset problem
 * of a fixed-window counter and is safe under concurrent calls within a
 * single Node.js process (all JS runs on one thread, so Map mutations
 * are atomic relative to each other).
 *
 * Multi-instance note:
 *   For horizontal scale, replace this in-memory store with a shared
 *   store (Redis ZSET scored by timestamp, or a DB-backed counter table).
 *   The interface stays the same.
 */

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

// Map<userId, number[]>  -- sorted ascending timestamps
const buckets = new Map();

/**
 * Check whether userId is within the rate limit and, if so, consume one
 * token.  Returns { ok, remaining, resetMs }.
 *
 * @param {string} userId
 * @param {number} nowMs  - current epoch ms (injectable for tests)
 */
export function checkAndConsume(userId, nowMs = Date.now()) {
  const windowStart = nowMs - WINDOW_MS;

  let timestamps = buckets.get(userId);
  if (!timestamps) {
    timestamps = [];
    buckets.set(userId, timestamps);
  }

  // Prune entries that have fallen outside the window
  while (timestamps.length > 0 && timestamps[0] <= windowStart) {
    timestamps.shift();
  }

  const currentCount = timestamps.length;

  if (currentCount >= RATE) {
    // Denied -- do not record this attempt
    const resetMs = timestamps[0] + WINDOW_MS;
    return { ok: false, remaining: 0, resetMs };
  }

  // Allowed -- record timestamp
  timestamps.push(nowMs);

  const remaining = Math.max(RATE - timestamps.length, 0);
  const resetMs = timestamps[0] + WINDOW_MS;
  return { ok: true, remaining, resetMs };
}

/**
 * Reset all buckets.  Useful in tests.
 */
export function _resetBuckets() {
  buckets.clear();
}
