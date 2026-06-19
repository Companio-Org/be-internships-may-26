import {
  insertSignal,
  getByIdemKey,
  listSignals
} from './db.js';

import { checkAndConsume } from './rateLimit.js';

function nowMs() {
  return Date.now();
}

export async function postSignal(req, reply) {
  const idem =
    req.headers['idempotency-key'] || null;

  const { userId, type, payload } =
    req.body || {};

  if (!userId || !type || payload === undefined) {
    return reply.code(400).send({
      error: 'invalid_body'
    });
  }

  const {
    ok,
    remaining,
    resetMs
  } = checkAndConsume(userId);

  if (!ok) {
    return reply.code(429).send({
      error: 'rate_limited',
      remaining,
      resetMs
    });
  }

  try {
    if (idem) {
      const existing =
        await getByIdemKey(idem);

      if (existing) {
        return existing;
      }
    }

    const createdAt = nowMs();

    const info = await insertSignal(
      userId,
      type,
      payload,
      idem,
      createdAt
    );

    return {
      id: info.lastInsertRowid,
      userId,
      type,
      payload: String(payload),
      idempotencyKey: idem,
      createdAt
    };
  } catch (err) {
    req.log.error(err);

    return reply.code(503).send({
      error: 'db_unavailable'
    });
  }
}

export async function getSignals(req, reply) {
  const {
    userId,
    limit = 20
  } = req.query || {};

  if (!userId) {
    return reply.code(400).send({
      error: 'missing_userId'
    });
  }

  try {
    const rows = await listSignals(
      userId,
      Math.min(Number(limit), 100)
    );

    return { items: rows };
  } catch (err) {
    req.log.error(err);

    return reply.code(503).send({
      error: 'db_unavailable'
    });
  }
}