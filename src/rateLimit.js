import { checkAndConsumeRate } from './db.js';

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

export function checkAndConsume(userId, nowMs = Date.now()) {
  const windowStart = Math.floor(nowMs / WINDOW_MS) * WINDOW_MS;
  const count = checkAndConsumeRate(userId, windowStart);
  const ok = count <= RATE;
  const remaining = Math.max(RATE - count, 0);
  const resetMs = windowStart + WINDOW_MS;
  return { ok, remaining, resetMs };
}
