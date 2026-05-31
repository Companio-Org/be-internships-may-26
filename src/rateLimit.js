const RATE = Number(
  process.env.RATE_LIMIT_PER_MIN || 5
);

const WINDOW_MS = 60_000;


const buckets = new Map();

function cleanup(currentBucket) {
  const threshold = currentBucket - 2;

  for (const key of buckets.keys()) {
    const bucketNumber = Number(
      key.split(':').pop()
    );

    if (bucketNumber < threshold) {
      buckets.delete(key);
    }
  }
}

export function checkAndConsume(
  userId,
  nowMs = Date.now()
) {
  const bucket = Math.floor(
    nowMs / WINDOW_MS
  );


  if (buckets.size > 1000) {
    cleanup(bucket);
  }

  const key = `${userId}:${bucket}`;

  const current =
    buckets.get(key) || 0;

  const next = current + 1;

  buckets.set(key, next);

  return {
    ok: next <= RATE,
    remaining: Math.max(
      RATE - next,
      0
    ),
    resetMs:
      (bucket + 1) * WINDOW_MS
  };
}