import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs(){ return Date.now(); }

// Helper for exponential backoff with jitter
async function withRetry(operation, maxRetries = 3) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return operation();
    } catch (error) {
      // If it's a Unique Constraint violation, DO NOT retry. Let it bubble up for idempotency.
      const isUniqueError = error.code === 'SQLITE_CONSTRAINT_UNIQUE' || error.code === 'SQLITE_CONSTRAINT' || (error.message && error.message.includes('UNIQUE'));
      
      if (attempt === maxRetries || isUniqueError) {
        throw error;
      }
      
      // Exponential backoff: 100ms, 200ms, 400ms + random jitter up to 50ms
      const delay = (100 * Math.pow(2, attempt - 1)) + (Math.random() * 50);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};
  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  const { ok, remaining, resetMs } = checkAndConsume(userId, nowMs());
  if (!ok) return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });

  try {
    const t = nowMs();
    // Wrapped in retry logic to handle transient DB failures
    const info = await withRetry(() => insertSignal(userId, type, payload, idem, t));
    return { id: info.lastInsertRowid, userId, type, payload: String(payload), idempotencyKey: idem, createdAt: t };
  } catch (e) {
    // ATOMIC IDEMPOTENCY: Catch unique constraint violation instead of check-then-insert
    const isUniqueError = e.code === 'SQLITE_CONSTRAINT_UNIQUE' || e.code === 'SQLITE_CONSTRAINT' || (e.message && e.message.includes('UNIQUE'));
    
    if (idem && isUniqueError) {
      const existing = getByIdemKey(idem);
      if (existing) return existing;
    }

    req.log.error({ err: e, ctx: 'insertSignal' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}

export async function getSignals(req, reply) {
  const { userId, limit = 20 } = req.query || {};
  if (!userId) return reply.code(400).send({ error: 'missing_userId' });
  const lim = Math.min(Number(limit) || 20, 100);
  
  try {
    // Wrapped in retry logic here as well
    const rows = await withRetry(() => listSignals(userId, lim));
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}