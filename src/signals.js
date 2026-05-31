import {
  insertSignal,
  getByIdemKey,
  getSignalById,
  listSignals
} from './db.js';

import { checkAndConsume } from './rateLimit.js';
import { retry } from './retry.js';

function nowMs() {
  return Date.now();
}

export async function postSignal(req, reply) {
  const idem =
    req.headers['idempotency-key'] || null;

  const {
    userId,
    type,
    payload
  } = req.body || {};

  if (
    !userId ||
    !type ||
    typeof payload === 'undefined'
  ) {
    return reply.code(400).send({
      error: 'invalid_body'
    });
  }

  const {
    ok,
    remaining,
    resetMs
  } = checkAndConsume(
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

  try {
    const t = nowMs();

    const info = await retry(() =>
      insertSignal(
        userId,
        type,
        payload,
        idem,
        t
      )
    );

    const created = await retry(() =>
      getSignalById(
        info.lastInsertRowid
      )
    );

    return created;

  } catch (e) {

    const duplicate =
      idem &&
      (
        e.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        String(e.message)
          .includes('UNIQUE')
      );

    if (duplicate) {
      try {
        const existing =
          await retry(() =>
            getByIdemKey(idem)
          );

        if (existing) {
          return existing;
        }

      } catch (err) {
        req.log.error({
          err,
          ctx: 'getByIdemKey'
        });
      }
    }

    req.log.error({
      err: e,
      ctx: 'insertSignal'
    });

    return reply.code(503).send({
      error: 'db_unavailable'
    });
  }
}

export async function getSignals(
  req,
  reply
) {
  const {
    userId,
    limit = 20
  } = req.query || {};

  if (!userId) {
    return reply.code(400).send({
      error: 'missing_userId'
    });
  }

  const lim = Math.min(
    Number(limit) || 20,
    100
  );

  try {
    const rows = await retry(() =>
      listSignals(
        userId,
        lim
      )
    );

    return {
      items: rows
    };

  } catch (e) {

    req.log.error({
      err: e,
      ctx: 'listSignals'
    });

    return reply.code(503).send({
      error: 'db_unavailable'
    });
  }
}