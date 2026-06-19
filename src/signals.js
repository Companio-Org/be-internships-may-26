import {
  insertSignal,
  getByIdemKey,
  listSignals
} from './db.js';

import {
  checkAndConsume
} from './rateLimit.js';

function nowMs() {
  return Date.now();
}

async function retry(fn) {

  const MAX_RETRIES = 5;

  for (let i = 0; i < MAX_RETRIES; i++) {

    try {

      return await fn();

    }

    catch (err) {

      if (i === MAX_RETRIES - 1) {

        throw err;

      }

      const delay =
        Math.min(
          1000,
          100 * Math.pow(2, i)
        );

      const jitter =
        Math.random() * 100;

      await new Promise(resolve =>

        setTimeout(
          resolve,
          delay + jitter
        )

      );

    }

  }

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

    if (idem) {

      const existing =

        await retry(() =>

          Promise.resolve(
            getByIdemKey(idem)
          )

        );

      if (existing) {

        return existing;

      }

    }

    const t = nowMs();

    const info =

      await retry(() =>

        Promise.resolve(

          insertSignal(
            userId,
            type,
            payload,
            idem,
            t
          )

        )

      );

    return {

      id:
        info.lastInsertRowid,

      userId,

      type,

      payload:
        String(payload),

      idempotencyKey:
        idem,

      createdAt:
        t

    };

  }

  catch (e) {

    if (
      e.code ===
      'SQLITE_CONSTRAINT_UNIQUE'
    ) {

      return getByIdemKey(
        idem
      );

    }

    req.log.error({

      err: e,

      ctx: 'insertSignal'

    });

    return reply.code(503).send({

      error:
        'db_unavailable'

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

      error:
        'missing_userId'

    });

  }

  const lim = Math.min(

    Number(limit) || 20,

    100

  );

  try {

    const rows =

      await retry(() =>

        Promise.resolve(

          listSignals(
            userId,
            lim
          )

        )

      );

    return {

      items: rows

    };

  }

  catch (e) {

    req.log.error({

      err: e,

      ctx: 'listSignals'

    });

    return reply.code(503).send({

      error:
        'db_unavailable'

    });

  }

}