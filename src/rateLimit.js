const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);

// Map<userId, { count, windowStart }>
const store = new Map();

export function checkAndConsume(userId, now) {
  const windowMs = 60 * 1000;

  let entry = store.get(userId);

  if (!entry || now - entry.windowStart >= windowMs) {
    entry = {
      count: 0,
      windowStart: now
    };
  }

  // increment safely
  entry.count += 1;

  store.set(userId, entry);

  const remaining = Math.max(0, RATE - entry.count);
  const resetMs = entry.windowStart + windowMs;

  if (entry.count > RATE) {
    return { ok: false, remaining: 0, resetMs };
  }

  return { ok: true, remaining, resetMs };
}