import db from './db.js';

export function checkRateLimit(userId) {
  const limit = parseInt(process.env.RATE_LIMIT_PER_MIN ?? '5');
  const windowStart = Date.now() - 60 * 1000;

  const count = db.getRateLimitCount(userId, windowStart);
  if (count >= limit) return false;

  db.addRateLimitEntry(userId);
  return true;
}