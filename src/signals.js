import { insertSignal, upsertSignal, getByIdemKey, listSignals, withRetry } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs() { return Date.now(); }

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};

  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  // 1. Idempotency check FIRST (before consuming rate limit quota).
  //    A retry of an already-successful request must not be penalised.
  if (idem) {
    try {
      const existing = await withRetry(() => getByIdemKey(idem));
      if (existing) {
        return reply.code(200).send(existing);
      }
    } catch (e) {
      req.log.error({ err: e, ctx: 'getByIdemKey' });
      return reply.code(503).send({ error: 'db_unavailable' });
    }
  }

  // 2. Rate limit check
  const { ok, remaining, resetMs } = checkAndConsume(userId, nowMs());
  if (!ok) {
    return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });
  }

  // 3. Insert — atomic upsert when idempotency key is present,
  //    plain insert otherwise.
  try {
    if (idem) {
      // upsertSignal is atomic: INSERT OR IGNORE + SELECT in one transaction.
      // Concurrent requests with the same key all converge on the same row.
      const row = await withRetry(() => upsertSignal(userId, type, payload, idem, nowMs()));
      return reply.code(200).send(row);
    } else {
      const t = nowMs();
      const info = await withRetry(() => insertSignal(userId, type, payload, null, t));
      return reply.code(200).send({
        id: info.lastInsertRowid,
        userId,
        type,
        payload: String(payload),
        idempotencyKey: null,
        createdAt: t,
      });
    }
  } catch (e) {
    req.log.error({ err: e, ctx: 'insertSignal' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}

export async function getSignals(req, reply) {
  const { userId, limit = 20 } = req.query || {};
  if (!userId) return reply.code(400).send({ error: 'missing_userId' });
  const lim = Math.min(Number(limit) || 20, 100);
  try {
    const rows = await withRetry(() => listSignals(userId, lim));
    return reply.code(200).send({ items: rows });
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
