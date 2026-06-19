import { checkAndConsumeRateLimit } from './db.js';

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);

/**
 * Check and consume rate limit for a user
 * Uses database-backed rate limiting for multi-instance safety
 * @param {string} userId - User identifier
 * @param {number} nowMs - Current timestamp in milliseconds
 * @returns {Object} {ok: boolean, remaining: number, resetMs: number}
 */
export function checkAndConsume(userId, nowMs = Date.now()) {
  return checkAndConsumeRateLimit(userId, nowMs, RATE);
}
