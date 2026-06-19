const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

// userId -> [timestamps]
const buckets = new Map();

export function checkAndConsume(userId, nowMs = Date.now()) {
  let arr = buckets.get(userId);

  if (!arr) {
    arr = [];
    buckets.set(userId, arr);
  }

  const windowStart = nowMs - WINDOW_MS;

  // remove old timestamps
  while (arr.length && arr[0] <= windowStart) {
    arr.shift();
  }

  if (arr.length >= RATE) {
    return {
      ok: false,
      remaining: 0,
      resetMs: arr[0] + WINDOW_MS
    };
  }

  arr.push(nowMs);

  return {
    ok: true,
    remaining: RATE - arr.length,
    resetMs: arr[0] ? arr[0] + WINDOW_MS : nowMs + WINDOW_MS
  };
}