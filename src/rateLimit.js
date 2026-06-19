const RATE = Number(
  process.env.RATE_LIMIT_PER_MIN || 5
);

const WINDOW_MS = 60_000;

const buckets = new Map();

export function checkAndConsume(
  userId,
  nowMs = Date.now()
) {
  let bucket = buckets.get(userId);

  if (
    !bucket ||
    nowMs >= bucket.windowStart + WINDOW_MS
  ) {
    bucket = {
      windowStart: nowMs,
      count: 0
    };
  }

  bucket.count += 1;

  buckets.set(userId, bucket);

  return {
    ok: bucket.count <= RATE,
    remaining: Math.max(
      RATE - bucket.count,
      0
    ),
    resetMs:
      bucket.windowStart + WINDOW_MS
  };
}