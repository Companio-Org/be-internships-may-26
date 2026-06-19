const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

const buckets = new Map();

export function checkAndConsume(userId, nowMs = Date.now()) {
  const requests = buckets.get(userId) || [];

  while (requests.length && requests[0] <= nowMs - WINDOW_MS) {
    requests.shift();
  }

  if (requests.length >= RATE) {
    return {
      ok: false,
      remaining: 0,
      resetMs: requests[0] + WINDOW_MS
    };
  }

  requests.push(nowMs);
  buckets.set(userId, requests);

  return {
    ok: true,
    remaining: RATE - requests.length,
    resetMs: requests[0] + WINDOW_MS
  };
}