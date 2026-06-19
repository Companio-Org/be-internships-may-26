import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs(){ return Date.now(); }

// Retry configuration
const MAX_RETRIES = 3;
const BASE_DELAY_MS = 50;

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function retryWithBackoff(fn, maxRetries = MAX_RETRIES) {
  let lastError;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      // Only retry on transient DB errors
      if (e.code === 'SQLITE_BUSY' || e.message?.includes('simulated_db_failure')) {
        const jitter = Math.random() * 20;
        const delay = BASE_DELAY_MS * Math.pow(2, attempt) + jitter;
        await sleep(delay);
        continue;
      }
      // Non-retryable error, throw immediately
      throw e;
    }
  }
  throw lastError;
}

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};
  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  const { ok, remaining, resetMs } = checkAndConsume(userId, nowMs());
  if (!ok) return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });

  // Check idempotency first with retry
  if (idem) {
    try {
      const existing = await retryWithBackoff(() => getByIdemKey(idem));
      if (existing) return existing;
    } catch (e) {
      req.log.error({ err: e, ctx: 'getByIdemKey' });
      return reply.code(503).send({ error: 'db_unavailable' });
    }
  }

  // Insert with retry - DB unique constraint prevents duplicates
  try {
    const t = nowMs();
    const info = await retryWithBackoff(() => insertSignal(userId, type, payload, idem, t));
    return { id: info.lastInsertRowid, userId, type, payload: String(payload), idempotencyKey: idem, createdAt: t };
  } catch (e) {
    // Check if duplicate key error (idempotency race condition)
    if (e.code === 'SQLITE_CONSTRAINT' && idem) {
      try {
        const existing = await retryWithBackoff(() => getByIdemKey(idem));
        if (existing) return existing;
      } catch (retryErr) {
        req.log.error({ err: retryErr, ctx: 'getByIdemKey-after-constraint' });
      }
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
    const rows = await retryWithBackoff(() => listSignals(userId, lim));
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
