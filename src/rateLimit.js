import { incrementRateCounter } from './db.js';

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

export function checkAndConsume(userId, nowMs = Date.now()) {
  const row = incrementRateCounter(userId, nowMs, WINDOW_MS);
  const ok = row.count <= RATE;
  const remaining = Math.max(RATE - row.count, 0);
  const resetMs = row.windowStart + WINDOW_MS;
  return { ok, remaining, resetMs };
}