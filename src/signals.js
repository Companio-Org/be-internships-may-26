import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs() {
  return Date.now();
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRetry(fn, retries = 3) {
  let delay = 50;

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return fn();
    } catch (err) {
      if (attempt === retries - 1) {
        throw err;
      }

      const jitter = Math.floor(Math.random() * 25);
      await sleep(delay + jitter);
      delay *= 2;
    }
  }
}

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;

  const { userId, type, payload } = req.body || {};

  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  const { ok, remaining, resetMs } = checkAndConsume(
    userId,
    nowMs()
  );

  if (!ok) {
    return reply.code(429).send({
      error: 'rate_limited',
      remaining,
      resetMs
    });
  }

  const createdAt = nowMs();

  try {
    const info = await withRetry(() =>
      insertSignal(
        userId,
        type,
        payload,
        idem,
        createdAt
      )
    );

    return {
      id: info.lastInsertRowid,
      userId,
      type,
      payload: String(payload),
      idempotencyKey: idem,
      createdAt
    };
  } catch (e) {
    const msg = String(e.message || '');

    if (
      idem &&
      (
        msg.includes('UNIQUE') ||
        msg.includes('constraint')
      )
    ) {
      try {
        const existing = await withRetry(() =>
          getByIdemKey(idem)
        );

        if (existing) {
          return existing;
        }
      } catch (_) {}
    }

    req.log.error({
      err: e,
      ctx: 'postSignal'
    });

    return reply.code(503).send({
      error: 'db_unavailable'
    });
  }
}

export async function getSignals(req, reply) {
  const { userId, limit = 20 } = req.query || {};

  if (!userId) {
    return reply.code(400).send({
      error: 'missing_userId'
    });
  }

  const lim = Math.min(Number(limit) || 20, 100);

  try {
    const rows = await withRetry(() =>
      listSignals(userId, lim)
    );

    return {
      items: rows
    };
  } catch (e) {
    req.log.error({
      err: e,
      ctx: 'getSignals'
    });

    return reply.code(503).send({
      error: 'db_unavailable'
    });
  }
}