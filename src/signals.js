export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};

  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  const { ok, remaining, resetMs } = checkAndConsume(userId, nowMs());

  if (!ok) {
    return reply.code(429).send({
      error: 'rate_limited',
      remaining,
      resetMs
    });
  }

  try {
    const t = nowMs();

    const info = insertSignal(
      userId,
      type,
      payload,
      idem,
      t
    );

    return {
      id: info.lastInsertRowid,
      userId,
      type,
      payload: String(payload),
      idempotencyKey: idem,
      createdAt: t
    };

  } catch (e) {

    if (
      idem &&
      (
        String(e.message).includes('UNIQUE') ||
        String(e.message).includes('constraint')
      )
    ) {
      const existing = getByIdemKey(idem);
      if (existing) return existing;
    }

    req.log.error({ err: e, ctx: 'insertSignal' });

    return reply.code(503).send({
      error: 'db_unavailable'
    });
  }
}