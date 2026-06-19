import { incrementRateLimit, deleteOldRateLimits } from './db.js';

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

export async function checkAndConsume(userId, nowMs = Date.now()) {
  const windowStart = Math.floor(nowMs / WINDOW_MS) * WINDOW_MS;

  try {
    await deleteOldRateLimits(nowMs - WINDOW_MS);
  } catch (e) {}

  const row = await incrementRateLimit(userId, windowStart);
  const count = row ? row.count : 1;

  const ok = count <= RATE;
  const resetMs = windowStart + WINDOW_MS;
  const remaining = Math.max(RATE - count, 0);

  return { ok, remaining, resetMs };
}
