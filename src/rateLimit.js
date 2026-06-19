const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);

const WINDOW_MS = 60_000;

const buckets = new Map();

export function checkAndConsume(userId, nowMs = Date.now()) {

  let bucket = buckets.get(userId);

  if (
    !bucket ||
    nowMs >= bucket.resetMs
  ) {

    bucket = {
      count: 0,
      resetMs: nowMs + WINDOW_MS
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

    resetMs: bucket.resetMs

  };

}