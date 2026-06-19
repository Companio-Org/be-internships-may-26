/**
 * Sliding Window Log Rate Limiter
 *
 * Instead of a single counter that resets, we store an array of timestamps
 * for each userId. On every request we:
 *   1. Prune timestamps older than WINDOW_MS
 *   2. Check if count < RATE → allow and push timestamp
 *   3. Otherwise → deny
 *
 * This is concurrency-safe for a single process because JavaScript is
 * single-threaded (no two calls race on the same array).
 */

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

/** @type {Map<string, number[]>} userId → sorted array of request timestamps */
const buckets = new Map();

// Periodically clean up expired entries to prevent memory leaks
const CLEANUP_INTERVAL = 5 * 60_000; // every 5 min
setInterval(() => {
  const cutoff = Date.now() - WINDOW_MS;
  for (const [userId, timestamps] of buckets) {
    // remove all expired timestamps
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }
    if (timestamps.length === 0) buckets.delete(userId);
  }
}, CLEANUP_INTERVAL).unref(); // unref so it doesn't keep the process alive

/**
 * Check whether a request from `userId` is allowed and consume a slot.
 *
 * @param {string} userId
 * @param {number} nowMs  – current time in ms (injectable for testing)
 * @returns {{ ok: boolean, remaining: number, resetMs: number }}
 */
export function checkAndConsume(userId, nowMs = Date.now()) {
  const windowStart = nowMs - WINDOW_MS;

  // Get or create the timestamp array
  let timestamps = buckets.get(userId);
  if (!timestamps) {
    timestamps = [];
    buckets.set(userId, timestamps);
  }

  // Prune timestamps outside the current window
  while (timestamps.length > 0 && timestamps[0] <= windowStart) {
    timestamps.shift();
  }

  // Decide
  const ok = timestamps.length < RATE;
  if (ok) {
    timestamps.push(nowMs);
  }

  const remaining = Math.max(RATE - timestamps.length, 0);
  // resetMs = when the oldest request in the window expires
  const resetMs = timestamps.length > 0 ? timestamps[0] + WINDOW_MS : nowMs + WINDOW_MS;

  return { ok, remaining, resetMs };
}
