import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

async function withRetry(fn) {
  const delays = [50, 150, 400];
  let lastErr;
  for (let i = 0; i <= delays.length; i++) {
    try {
      return fn();
    } catch (e) {
      const transient = e.code === 'SQLITE_BUSY' || e.message?.includes('simulated_db_failure');
      if (!transient) throw e;
      lastErr = e;
      if (i < delays.length) {
        const jitter = Math.floor(Math.random() * 30);
        await new Promise(r => setTimeout(r, delays[i] + jitter));
      }
    }
  }
  throw lastErr;
}

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};

  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  const { ok, remaining, resetMs } = checkAndConsume(userId, Date.now());
  if (!ok) return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });

  if (idem) {
    try {
      const existing = await withRetry(() => getByIdemKey(idem));
      if (existing) return reply.code(200).send(existing);
    } catch (e) {
      req.log.error({ err: e, ctx: 'getByIdemKey' });
      return reply.code(503).send({ error: 'db_unavailable' });
    }
  }

  const t = Date.now();
  try {
    const info = await withRetry(() => insertSignal(userId, type, payload, idem, t));
    return reply.code(200).send({
      id: info.lastInsertRowid,
      userId,
      type,
      payload: String(payload),
      idempotencyKey: idem,
      createdAt: t,
    });
  } catch (e) {
    const isUnique = e.code === 'SQLITE_CONSTRAINT_UNIQUE' || e.message?.includes('UNIQUE constraint');
    if (idem && isUnique) {
      try {
        const existing = await withRetry(() => getByIdemKey(idem));
        if (existing) return reply.code(200).send(existing);
      } catch (_) {}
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
    const rows = await withRetry(() => listSignals(userId, lim));
    return reply.code(200).send({ items: rows });
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
