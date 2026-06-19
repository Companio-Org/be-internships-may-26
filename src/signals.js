import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';
import { withRetry } from './retry.js';

function nowMs(){ return Date.now(); }

function isUniqueViolation(err) {
  return err && (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint/i.test(err.message || ''));
}

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};
  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  let rl;
  try {
    rl = await withRetry(() => checkAndConsume(userId, nowMs()));
  } catch (e) {
    req.log.error({ err: e, ctx: 'rateLimit' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
  if (!rl.ok) return reply.code(429).send({ error: 'rate_limited', remaining: rl.remaining, resetMs: rl.resetMs });

  const t = nowMs();
  try {
    const result = await withRetry(() => {
      try {
        const info = insertSignal(userId, type, payload, idem, t);
        return { id: info.lastInsertRowid, userId, type, payload: String(payload), idempotencyKey: idem, createdAt: t };
      } catch (e) {
        if (idem && isUniqueViolation(e)) {
          const existing = getByIdemKey(idem);
          if (existing) return existing;
        }
        throw e;
      }
    });
    return result;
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
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}