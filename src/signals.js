import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';
import { withRetry } from './retry.js';

function nowMs() {
  return Date.now();
}

function isUniqueViolation(err) {
  const msg = (err.message || '') + (err.code || '');
  return msg.includes('UNIQUE') || msg.includes('SQLITE_CONSTRAINT');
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
    const result = await withRetry(() => {
      if (idem) {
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
          if (isUniqueViolation(insertErr)) {
            const existing = getByIdemKey(idem);
            if (existing) return existing;
          }
          throw insertErr; 
        }
      }

      const info = insertSignal(userId, type, payload, null, t);
      return {
        id: Number(info.lastInsertRowid),
        userId,
        type,
        payload: String(payload),
        idempotencyKey: null,
        createdAt: t,
      };
    });

    return result;
  } catch (e) {
    req.log.error({ err: e, ctx: 'postSignal' });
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
