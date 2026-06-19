import { insertSignal, getByIdemKey, listSignals, runWithRetry } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs(){ return Date.now(); }

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};
  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  let limitResult;
  try {
    limitResult = await checkAndConsume(userId, nowMs());
  } catch (e) {
    req.log.error({ err: e, ctx: 'rateLimit' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }

  const { ok, remaining, resetMs } = limitResult;
  if (!ok) return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });

  if (idem) {
    try {
      const existing = await runWithRetry(() => getByIdemKey(idem));
      if (existing) return existing;
    } catch (e) {
      req.log.error({ err: e, ctx: 'getByIdemKey' });
      return reply.code(503).send({ error: 'db_unavailable' });
    }
  }

  try {
    const t = nowMs();
    const info = await runWithRetry(() => insertSignal(userId, type, payload, idem, t));
    return { id: info.lastInsertRowid, userId, type, payload: String(payload), idempotencyKey: idem, createdAt: t };
  } catch (e) {
    if (idem && (e.code === 'SQLITE_CONSTRAINT_UNIQUE' || e.code === 'SQLITE_CONSTRAINT')) {
      try {
        const existing = await runWithRetry(() => getByIdemKey(idem));
        if (existing) return existing;
      } catch (err) {
        req.log.error({ err: err, ctx: 'getByIdemKeyAfterConstraint' });
        return reply.code(503).send({ error: 'db_unavailable' });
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
    const rows = await runWithRetry(() => listSignals(userId, lim));
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
