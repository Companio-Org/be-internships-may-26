/**
 * Sliding-window rate limiter (per-userId, in-process).
 *
 * Concurrency-safe within a single Node.js process because JavaScript is
 * single-threaded for synchronous code paths.  For multi-instance deployments
 * this would be swapped for a Redis-backed limiter (see SCALE.md).
 *
 * Algorithm: keep an array of request timestamps per userId. On each call,
 * prune timestamps older than WINDOW_MS, then check count.
 */

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

/** @type {Map<string, number[]>} userId → sorted list of timestamps */
const buckets = new Map();

/**
 * Check whether a request from `userId` is within rate limits.
 * If allowed, the request is consumed (timestamp recorded).
 *
 * @param {string} userId
 * @param {number} [nowMs]  - injectable clock for testing
 * @returns {{ ok: boolean, remaining: number, resetMs: number }}
 */
export function checkAndConsume(userId, nowMs = Date.now()) {
  const windowStart = nowMs - WINDOW_MS;

  let timestamps = buckets.get(userId);
  if (!timestamps) {
    timestamps = [];
    buckets.set(userId, timestamps);
  }

  // Prune expired timestamps (they are sorted, so find cutoff index)
  let cutoff = 0;
  while (cutoff < timestamps.length && timestamps[cutoff] <= windowStart) {
    cutoff++;
  }
  if (cutoff > 0) {
    timestamps.splice(0, cutoff);
  }

  // Determine the earliest timestamp to compute reset
  const resetMs =
    timestamps.length > 0 ? timestamps[0] + WINDOW_MS : nowMs + WINDOW_MS;

  if (timestamps.length >= RATE) {
    // Over limit – do NOT record this request
    return { ok: false, remaining: 0, resetMs };
  }

  // Consume: record this timestamp
  timestamps.push(nowMs);

  const remaining = Math.max(RATE - timestamps.length, 0);
  return { ok: true, remaining, resetMs };
}

/**
 * Exposed for testing – clear all buckets.
 */
export function _resetBuckets() {
  buckets.clear();
}

// Background cleanup to prevent memory leaks from inactive users
const cleanupInterval = setInterval(() => {
  const windowStart = Date.now() - WINDOW_MS;
  for (const [userId, timestamps] of buckets.entries()) {
    // Prune expired timestamps
    let cutoff = 0;
    while (cutoff < timestamps.length && timestamps[cutoff] <= windowStart) {
      cutoff++;
    }
    if (cutoff > 0) {
      timestamps.splice(0, cutoff);
    }
    // Remove bucket entirely if empty
    if (timestamps.length === 0) {
      buckets.delete(userId);
    }
  }
}, 60_000);

// Allow Node to exit cleanly if this is the only active handle
cleanupInterval.unref();

