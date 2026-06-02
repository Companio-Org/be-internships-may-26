import { upsertSignal, listSignals, withRetry } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs() { return Date.now(); }

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};
  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  // rate limit (DB-backed, safe across instances)
  let rl;
  try {
    rl = checkAndConsume(userId, nowMs());
  } catch (e) {
    req.log.error({ err: e, ctx: 'rateLimitCheck' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
  if (!rl.ok) return reply.code(429).send({ error: 'rate_limited', remaining: rl.remaining, resetMs: rl.resetMs });

  // upsert handles idempotency via UNIQUE constraint — no check-then-insert race
  try {
    const t = nowMs();
    const result = withRetry(() => upsertSignal(userId, type, payload, idem, t));
    return {
      id: result.id,
      userId: result.userId,
      type: result.type,
      payload: result.payload,
      idempotencyKey: result.idempotencyKey,
      createdAt: result.createdAt,
    };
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
    const rows = withRetry(() => listSignals(userId, lim));
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
