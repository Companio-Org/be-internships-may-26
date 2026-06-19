// Sliding-window rate limiter (in-memory, single-process)
// For multi-instance production: replace buckets Map with Redis ZADD/ZCOUNT
// using the same sliding-window logic per userId key.

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

// Map<userId, number[]> — stores timestamps of requests within the window
const buckets = new Map();

export function checkAndConsume(userId, nowMs = Date.now()) {
  const wStart = nowMs - WINDOW_MS;

  // Get existing timestamps, evict those outside the window
  let timestamps = buckets.get(userId) || [];
  timestamps = timestamps.filter((t) => t > wStart);

  const ok = timestamps.length < RATE;

  if (ok) {
    // Only record the request if it is allowed
    timestamps.push(nowMs);
  }

  buckets.set(userId, timestamps);

  const remaining = Math.max(RATE - timestamps.length, 0);
  // Reset time: when the oldest request in the window falls out
  const resetMs = timestamps.length > 0 ? timestamps[0] + WINDOW_MS : nowMs + WINDOW_MS;

  return { ok, remaining, resetMs };
}
