/**
 * Sliding window rate limiter.
 * Tracks request timestamps per user; prunes expired entries each call.
 *
 * Multi-instance: swap the in-memory Map for a Redis sorted set per user.
 * Use a Lua script to atomically ZREMRANGEBYSCORE + ZCARD + ZADD so the
 * check-and-consume stays atomic across instances.
 */

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

const buckets = new Map(); // userId -> timestamp[]

/** @returns {{ ok: boolean, remaining: number, resetMs: number }} */
export function checkAndConsume(userId, nowMs = Date.now()) {
  const windowStart = nowMs - WINDOW_MS;

  let timestamps = buckets.get(userId);
  if (!timestamps) {
    timestamps = [];
    buckets.set(userId, timestamps);
  }

  // Drop timestamps outside the window
  while (timestamps.length > 0 && timestamps[0] <= windowStart) {
    timestamps.shift();
  }

  if (timestamps.length >= RATE) {
    return { ok: false, remaining: 0, resetMs: timestamps[0] + WINDOW_MS };
  }

  timestamps.push(nowMs);
  return {
    ok: true,
    remaining: Math.max(RATE - timestamps.length, 0),
    resetMs: timestamps[0] + WINDOW_MS,
  };
}

/** Reset state (for tests). */
export function _resetForTesting() {
  buckets.clear();
}
