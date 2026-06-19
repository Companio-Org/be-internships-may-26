import { upsertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';
import { withRetry } from './retry.js';

/**
 * POST /v1/signals
 *
 * Three-step flow (order matters):
 *
 *  1. Idempotency check (READ, before rate-limit)
 *     If an Idempotency-Key is supplied and the key already exists in the DB,
 *     return the existing row immediately. Replays are free — they do NOT
 *     consume a rate-limit token. The DB lookup is wrapped with withRetry so
 *     transient failures are handled transparently.
 *
 *  2. Rate-limit check
 *     Only genuinely new signals reach this step. If the user is over their
 *     per-minute quota, return 429 with a Retry-After header indicating how
 *     many seconds until the oldest token in their window expires.
 *
 *  3. Atomic upsert (WRITE)
 *     Insert the new signal. The UNIQUE constraint on idempotency_key is the
 *     final concurrency safety net: if two requests with the same key race
 *     past step 1 simultaneously, only one DB insert succeeds; the other
 *     gets the existing row back from upsertSignal's conflict handler.
 *     Wrapped with withRetry for transient DB failures.
 */
export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};

  // Validate required fields
  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  // ── Step 1: Idempotency replay check ──────────────────────────────────────
  if (idem) {
    try {
      const existing = await withRetry(() => getByIdemKey(idem), { logger: req.log });
      if (existing) {
        req.log.info({ idempotencyKey: idem, existingId: existing.id }, 'idempotent_replay');
        return existing;
      }
    } catch (e) {
      req.log.error({ err: e, ctx: 'getByIdemKey', retriesExhausted: true }, 'db_unavailable');
      reply.header('Retry-After', '1');
      return reply.code(503).send({ error: 'db_unavailable' });
    }
  }

  // ── Step 2: Rate-limit check ───────────────────────────────────────────────
  const { ok, remaining, resetMs } = checkAndConsume(userId);
  if (!ok) {
    const retryAfterSec = Math.max(1, Math.ceil((resetMs - Date.now()) / 1000));
    req.log.warn({ userId, remaining, resetMs }, 'rate_limited');
    reply.header('Retry-After', String(retryAfterSec));
    return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });
  }

  // ── Step 3: Atomic upsert ──────────────────────────────────────────────────
  try {
    const { row } = await withRetry(
      () => upsertSignal(userId, type, payload, idem, Date.now()),
      { logger: req.log }
    );
    return row;
  } catch (e) {
    req.log.error({ err: e, ctx: 'upsertSignal', retriesExhausted: true }, 'db_unavailable');
    reply.header('Retry-After', '1');
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}

/**
 * GET /v1/signals?userId=...&limit=...
 *
 * Lists signals for a user (most recent first), capped at 100.
 * DB call is wrapped with withRetry for transient failures.
 */
export async function getSignals(req, reply) {
  const { userId, limit = 20 } = req.query || {};
  if (!userId) return reply.code(400).send({ error: 'missing_userId' });
  const lim = Math.min(Number(limit) || 20, 100);
  try {
    const rows = await withRetry(() => listSignals(userId, lim), { logger: req.log });
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals', retriesExhausted: true }, 'db_unavailable');
    reply.header('Retry-After', '1');
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
