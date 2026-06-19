import { consumeRateLimit } from './db.js';
import { withRetry } from './retry.js';

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);

export async function checkAndConsume(userId, nowMs = Date.now()) {
  return withRetry(() => consumeRateLimit(userId, RATE, nowMs));
}