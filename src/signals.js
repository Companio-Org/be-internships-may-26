import { insertSignal, listSignals, withDbRetry } from './db.js';
import { checkAndConsume } from './rateLimit.js';

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};
  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  // edge case: an early read-then-check here (getByIdemKey before insert) creates a
  // race window where two concurrent requests with the same new idempotency key both
  // see "not found", both consume a rate-limit token, and only one actually inserts.
  // skipping the early read and relying on ON CONFLICT(idempotency_key) DO NOTHING
  // inside insertSignal keeps the check-and-insert atomic — replays are caught at
  // insert time, so no rate-limit token is ever wasted on a duplicate.
  const { ok, remaining, resetMs } = await checkAndConsume(userId);
  if (!ok) return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });

  try {
    const row = await withDbRetry(() => insertSignal(userId, type, payload, idem, Date.now()));
    return row;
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
    const rows = await withDbRetry(() => listSignals(userId, lim));
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
