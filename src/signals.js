import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs() {
  return Date.now();
}

async function withRetry(
  fn,
  { maxAttempts = 4, baseMs = 50, capMs = 1000 } = {}
) {
  let lastErr;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return fn();
    } catch (err) {
      lastErr = err;

      if (
        err.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        err.code === 'SQLITE_CONSTRAINT'
      ) {
        throw err;
      }

      if (attempt < maxAttempts - 1) {
        const ceiling = Math.min(capMs, baseMs * 2 ** attempt);

        await new Promise((resolve) =>
          setTimeout(resolve, Math.random() * ceiling)
        );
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

  // Replays should not consume rate limit quota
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

  const { ok, remaining, resetMs } = checkAndConsume(userId, nowMs());

  if (!ok) {
    return reply
      .code(429)
      .send({ error: 'rate_limited', remaining, resetMs });
  }

  try {
    const t = nowMs();

    const info = await withRetry(() =>
      insertSignal(userId, type, payload, idem, t)
    );

    return reply.code(200).send({
      id: Number(info.lastInsertRowid),
      userId,
      type,
      payload: String(payload),
      idempotencyKey: idem,
      createdAt: t,
    });
  } catch (e) {
    // Handle concurrent requests with same idempotency key
    if (
      idem &&
      (e.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        e.code === 'SQLITE_CONSTRAINT')
    ) {
      try {
        const existing = await withRetry(() => getByIdemKey(idem));

        if (existing) {
          return reply.code(200).send(existing);
        }
      } catch (e2) {
        req.log.error({
          err: e2,
          ctx: 'getByIdemKey_fallback',
        });
      }
    }

    req.log.error({ err: e, ctx: 'insertSignal' });

    return reply.code(503).send({
      error: 'db_unavailable',
    });
  }
}

export async function getSignals(req, reply) {
  const { userId, limit = 20 } = req.query || {};

  if (!userId) {
    return reply.code(400).send({
      error: 'missing_userId',
    });
  }

  const lim = Math.min(Number(limit) || 20, 100);

  try {
    const rows = await withRetry(() =>
      listSignals(userId, lim)
    );

    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });

    return reply.code(503).send({
      error: 'db_unavailable',
    });
  }
}