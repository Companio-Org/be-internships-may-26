import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs() {
  return Date.now();
}

// retry with exponential backoff + jitter
async function retry(fn, retries = 3) {
  let lastErr;

  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;

      if (i === retries - 1) break;

      const delay = Math.pow(2, i) * 50 + Math.random() * 50;
      await new Promise(res => setTimeout(res, delay));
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

  // rate limit
  let rate;
  try {
    rate = checkAndConsume(userId, nowMs());
  } catch (e) {
    req.log.error({ err: e, ctx: 'rate_limit' });
    return reply.code(503).send({ error: 'rate_limiter_failed' });
  }

  const { ok, remaining, resetMs } = rate;

  if (!ok) {
    return reply.code(429).send({ error: 'rate_limited', remaining, resetMs });
  }

  try {
    // idempotency check
    if (idem) {
      const existing = await retry(() => getByIdemKey(idem));
      if (existing) {
        return reply.code(200).send(existing);
      }
    }

    const t = nowMs();

    let info;
    try {
      info = await retry(() =>
        insertSignal(userId, type, payload, idem, t)
      );
    } catch (err) {
      // handle duplicate race
      if (idem) {
        const existing = await retry(() => getByIdemKey(idem));
        if (existing) {
          return reply.code(200).send(existing);
        }
      }
      throw err;
    }

    return reply.code(201).send({
      id: info.lastInsertRowid,
      userId,
      type,
      payload: String(payload),
      idempotencyKey: idem,
      createdAt: t
    });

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
    return reply.code(200).send({ items: rows });
  } catch (e) {
    req.log.error({ err: e, ctx: 'getSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}