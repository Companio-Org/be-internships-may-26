import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs(){ return Date.now(); }

// retry with exponential backoff + jitter
async function retry(fn, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      return fn();
    } catch (err) {
      if (i === retries - 1) throw err;
      const delay = Math.pow(2, i) * 50 + Math.random() * 50;
      await new Promise(res => setTimeout(res, delay));
    }
  }
}

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};

  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  // rate limit
  const { ok, remaining, resetMs } = checkAndConsume(userId, nowMs());
  if (!ok) {
    return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });
  }

  try {
    //  idempotency (safe)
    if (idem) {
      const existing = await retry(() => getByIdemKey(idem));
      if (existing) return existing;
    }

    const t = nowMs();

    let info;
    try {
      info = await retry(() =>
        insertSignal(userId, type, payload, idem, t)
      );
    } catch (err) {
      // ✅ handle duplicate race condition
      if (idem) {
        const existing = await retry(() => getByIdemKey(idem));
        if (existing) return existing;
      }
      throw err;
    }

    return {
      id: info.lastInsertRowid,
      userId,
      type,
      payload: String(payload),
      idempotencyKey: idem,
      createdAt: t
    };

  } catch (e) {
    req.log.error({ err: e, ctx: 'postSignal' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}

export async function getSignals(req, reply) {
  const { userId, limit = 20 } = req.query || {};

  if (!userId) {
    return reply.code(400).send({ error: 'missing_userId' });
  }

  const lim = Math.min(Number(limit) || 20, 100);

  try {
    const rows = await retry(() => listSignals(userId, lim));
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'getSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}