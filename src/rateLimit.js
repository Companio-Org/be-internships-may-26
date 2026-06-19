const limit = parseInt(process.env.RATE_LIMIT_PER_MIN || '5', 10);
const windowMs = 60000;
const buckets = new Map();

export class RateLimitError extends Error {
  constructor(retryAfter) {
    super('rate_limit_exceeded');
    this.retryAfter = retryAfter;
    this.statusCode = 429;
  }
}

export function checkRateLimit(userId) {
  const now = Date.now();
  const cutoff = now - windowMs;
  let timestamps = buckets.get(userId) || [];
  timestamps = timestamps.filter(ts => ts > cutoff);
  if (timestamps.length >= limit) {
    const oldest = timestamps[0];
    const retryAfter = Math.ceil((oldest + windowMs - now) / 1000);
    throw new RateLimitError(retryAfter);
  }
  timestamps.push(now);
  buckets.set(userId, timestamps);
}
