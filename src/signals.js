import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs() {
  return Date.now();
}

/* ---------- retry/backoff with jitter for transient DB failures ---------- */

const MAX_RETRIES = 3;
const BASE_DELAY_MS = 50;

/**
 * Execute `fn` with exponential back-off + jitter on transient DB errors.
 * Returns the result of fn() on success, or throws on exhaustion.
 */
async function withRetry(fn, log) {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return fn();
    } catch (err) {
      const isTransient =
        err.code === 'SQLITE_BUSY' ||
        err.message === 'simulated_db_failure';

      if (!isTransient || attempt === MAX_RETRIES) {
        throw err;
      }

      // Exponential back-off with full jitter
      const delay = BASE_DELAY_MS * Math.pow(2, attempt) * (0.5 + Math.random() * 0.5);
      if (log) log.warn({ attempt, delay: Math.round(delay) }, 'db transient failure, retrying');
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

/* ---------- POST /v1/signals ---------- */

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};

  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  // Rate-limit check (per userId)
  const { ok, remaining, resetMs } = checkAndConsume(userId, nowMs());
  if (!ok) {
    return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });
  }

  // --- Atomic idempotency ---
  // Strategy: INSERT-first with UNIQUE constraint on idempotency_key.
  // If it collides (SQLITE_CONSTRAINT), SELECT the existing row.
  // This avoids the check-then-insert race entirely.

  const t = nowMs();

  try {
    const result = await withRetry(() => {
      if (idem) {
        // Attempt atomic insert; rely on UNIQUE constraint for dedup
        try {
          const info = insertSignal(userId, type, payload, idem, t);
          return {
            id: Number(info.lastInsertRowid),
            userId,
            type,
            payload: String(payload),
            idempotencyKey: idem,
            createdAt: t,
          };
        } catch (insertErr) {
          // Unique-constraint violation → return existing row
          if (
            insertErr.code === 'SQLITE_CONSTRAINT' ||
            insertErr.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
            (insertErr.message && insertErr.message.includes('UNIQUE constraint failed'))
          ) {
            const existing = getByIdemKey(idem);
            if (existing) {
              existing.id = Number(existing.id);
              return existing;
            }
          }
          throw insertErr; // re-throw non-constraint errors for retry logic
        }
      } else {
        // No idempotency key – plain insert
        const info = insertSignal(userId, type, payload, null, t);
        return {
          id: Number(info.lastInsertRowid),
          userId,
          type,
          payload: String(payload),
          idempotencyKey: null,
          createdAt: t,
        };
      }
    }, req.log);

    return result;
  } catch (e) {
    req.log.error({ err: e, ctx: 'insertSignal' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}

/* ---------- GET /v1/signals ---------- */

export async function getSignals(req, reply) {
  const { userId, limit = 20 } = req.query || {};
  if (!userId) return reply.code(400).send({ error: 'missing_userId' });

  const lim = Math.min(Number(limit) || 20, 100);

  try {
    const rows = await withRetry(() => listSignals(userId, lim), req.log);
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
