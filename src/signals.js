import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs() { return Date.now(); }

// ─── Task 3: Retry with exponential backoff + jitter ────────────────────────
const MAX_RETRIES  = 3;
const BASE_DELAY   = 100;  // ms

/**
 * Retry a synchronous DB function with exponential backoff and jitter.
 *
 * HOW IT WORKS:
 * 1. Try executing the function.
 * 2. If it throws (e.g. simulated SQLITE_BUSY from maybeFail()), wait and retry.
 * 3. Each retry waits longer: 100ms → 200ms → 400ms (exponential).
 * 4. Jitter adds randomness (±50%) so many retrying clients don't stampede
 *    the DB at the same moment.
 * 5. After MAX_RETRIES failures, we give up and throw the error.
 *
 * @param {Function} fn  – the DB function to call
 * @param {number} retries – max retries remaining
 * @returns {Promise<*>}   – whatever fn returns
 */
async function withRetry(fn, retries = MAX_RETRIES) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return fn();
    } catch (err) {
      if (attempt >= retries) throw err;
      // Exponential backoff: 100ms, 200ms, 400ms …
      const delay = BASE_DELAY * Math.pow(2, attempt);
      // Jitter: randomize ±50% so concurrent retriers don't collide
      const jitter = delay * (0.5 + Math.random());
      await new Promise(r => setTimeout(r, jitter));
    }
  }
}

// ─── Task 2 + 3: POST handler with atomic idempotency + retry/backoff ───────
export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};

  // Validate body
  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  // Rate limit check (in-memory, no retry needed)
  const { ok, remaining, resetMs } = checkAndConsume(userId, nowMs());
  if (!ok) return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });

  // ── Idempotency path ──────────────────────────────────────────────────────
  if (idem) {
    try {
      // First check: does this key already exist?
      const existing = await withRetry(() => getByIdemKey(idem));
      if (existing) return existing; // return the same resource, no duplicate

      // Attempt atomic insert — the UNIQUE constraint on idempotency_key
      // prevents duplicates even under concurrent requests (Task 2).
      const t = nowMs();
      try {
        const info = await withRetry(() => insertSignal(userId, type, payload, idem, t));
        return {
          id: Number(info.lastInsertRowid),
          userId, type,
          payload: String(payload),
          idempotencyKey: idem,
          createdAt: t
        };
      } catch (insertErr) {
        // If we get a UNIQUE constraint violation it means a concurrent request
        // raced us and inserted first — just return that existing row.
        if (insertErr.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
            (insertErr.message && insertErr.message.includes('UNIQUE constraint'))) {
          const raced = await withRetry(() => getByIdemKey(idem));
          if (raced) return raced;
        }
        throw insertErr; // re-throw other errors
      }
    } catch (e) {
      req.log.error({ err: e, ctx: 'postSignal:idempotent' });
      return reply.code(503).send({ error: 'db_unavailable' });
    }
  }

  // ── Non-idempotent path ───────────────────────────────────────────────────
  try {
    const t = nowMs();
    const info = await withRetry(() => insertSignal(userId, type, payload, null, t));
    return {
      id: Number(info.lastInsertRowid),
      userId, type,
      payload: String(payload),
      idempotencyKey: null,
      createdAt: t
    };
  } catch (e) {
    req.log.error({ err: e, ctx: 'insertSignal' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}

// ─── GET handler with retry/backoff ─────────────────────────────────────────
export async function getSignals(req, reply) {
  const { userId, limit = 20 } = req.query || {};
  if (!userId) return reply.code(400).send({ error: 'missing_userId' });
  const lim = Math.min(Number(limit) || 20, 100);
  try {
    const rows = await withRetry(() => listSignals(userId, lim));
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
