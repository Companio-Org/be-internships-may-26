import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs(){ return Date.now(); }

// Retry configuration
const MAX_RETRIES = 3;
const INITIAL_BACKOFF_MS = 10;
const MAX_BACKOFF_MS = 1000;
const JITTER_FACTOR = 0.1;

/**
 * Calculate exponential backoff with jitter
 * @param {number} attempt - Attempt number (0-indexed)
 * @returns {number} Backoff time in milliseconds
 */
function calculateBackoff(attempt) {
  const exponentialBackoff = Math.min(
    INITIAL_BACKOFF_MS * Math.pow(2, attempt),
    MAX_BACKOFF_MS
  );
  const jitter = exponentialBackoff * JITTER_FACTOR * Math.random();
  return exponentialBackoff + jitter;
}

/**
 * Retry a function with exponential backoff
 * @param {Function} fn - Async function to retry
 * @param {string} context - Context for logging
 * @returns {Promise<any>} Result of the function
 * @throws {Error} If all retries are exhausted
 */
async function withRetry(fn, context) {
  let lastError;
  
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      
      // Only retry on transient errors
      if (!isTransientError(e)) {
        throw e;
      }
      
      if (attempt < MAX_RETRIES - 1) {
        const backoffMs = calculateBackoff(attempt);
        await new Promise(resolve => setTimeout(resolve, backoffMs));
      }
    }
  }
  
  throw lastError;
}

/**
 * Check if an error is transient (should be retried)
 * @param {Error} error - Error object
 * @returns {boolean}
 */
function isTransientError(error) {
  // SQLite busy/locked errors are transient
  if (error.code === 'SQLITE_BUSY' || error.code === 'SQLITE_IOERR') {
    return true;
  }
  // Check error message for simulated failures
  if (error.message && error.message.includes('simulated_db_failure')) {
    return true;
  }
  return false;
}

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};
  
  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  // Check rate limit
  const { ok, remaining, resetMs } = checkAndConsume(userId, nowMs());
  if (!ok) {
    return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });
  }

  try {
    // Insert signal with atomic idempotency handling
    const t = nowMs();
    const result = await withRetry(
      () => Promise.resolve(insertSignal(userId, type, payload, idem, t)),
      'insertSignal'
    );
    
    return {
      id: result.lastInsertRowid,
      userId,
      type,
      payload: String(payload),
      idempotencyKey: idem,
      createdAt: t
    };
  } catch (e) {
    req.log.error({ err: e, ctx: 'postSignal', userId, idem });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}

export async function getSignals(req, reply) {
  const { userId, limit = 20 } = req.query || {};
  if (!userId) return reply.code(400).send({ error: 'missing_userId' });
  
  const lim = Math.min(Number(limit) || 20, 100);
  
  try {
    const rows = await withRetry(
      () => Promise.resolve(listSignals(userId, lim)),
      'listSignals'
    );
    
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'getSignals', userId });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
