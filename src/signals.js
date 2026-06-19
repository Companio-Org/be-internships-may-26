import { insertSignal, getByIdemKey, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs() {
  return Date.now();
}

function isUniqueConflict(e) {
  return (
    String(e?.message || '').includes('UNIQUE') ||
    String(e?.code || '').includes('CONSTRAINT')
  );
}

/**
 * Retry helper with exponential backoff + jitter.
 *
 * Fix vs. original: `fn()` is now awaited. The original did `return fn()`
 * without awaiting, which meant the try/catch only ever caught *synchronous*
 * throws. better-sqlite3 / node:sqlite are synchronous so this happened to
 * work today, but it's a landmine: any future async DB client (or a
 * promise-based wrapper) would have its rejections escape the retry loop
 * entirely, uncaught. Awaiting fixes this for both sync and async fn.
 */
async function retry(fn, retries = 3) {
  let delay = 50;

  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i === retries - 1) throw e;

      await new Promise((resolve) =>
        setTimeout(resolve, delay + Math.random() * 25)
      );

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

  // checkAndConsume is async when backed by Redis (multi-instance safe) and
  // sync (wrapped in a resolved value) when using the local in-memory
  // fallback. Awaiting works correctly for both.
  const { ok, remaining, resetMs } = await checkAndConsume(userId, nowMs());

  if (!ok) {
    return reply.code(429).send({
      error: 'rate_limited',
      remaining,
      resetMs
    });
  }

  const t = nowMs();

  try {
    // Fix: a UNIQUE constraint violation is a deterministic outcome, not a
    // transient failure - retrying it 3 times just wastes time (and delays
    // returning the already-existing resource to the client). So we attempt
    // the insert ONCE here, and only wrap genuinely transient DB errors
    // (anything that isn't a UNIQUE conflict) in the retry loop.
    const info = await insertSignal(userId, type, payload, idem, t);

    return {
      id: info.lastInsertRowid,
      userId,
      type,
      payload: String(payload),
      idempotencyKey: idem,
      createdAt: t
    };
  } catch (e) {
    if (idem && isUniqueConflict(e)) {
      // Someone (possibly this same client, possibly a concurrent request)
      // already inserted a row for this idempotency key. Fetch and return
      // it. This lookup itself can still hit a transient DB error, so it's
      // reasonable to retry it.
      try {
        const existing = await retry(() => getByIdemKey(idem));
        if (existing) {
          return existing;
        }
      } catch (lookupErr) {
        // Fix: the original code fell through to a generic 503 here, which
        // is misleading - the write that caused the UNIQUE conflict in the
        // first place DID succeed (that's *why* we hit a conflict). The
        // client's data exists; we just transiently failed to read it back.
        // Surface that distinction instead of claiming "db_unavailable".
        req.log.error({ err: lookupErr, ctx: 'getByIdemKey_after_conflict' });
        return reply.code(503).send({
          error: 'db_unavailable_during_idempotent_lookup',
          message:
            'A record for this Idempotency-Key was already created, but it could not be retrieved right now. Retry the request with the same Idempotency-Key; no duplicate will be created.'
        });
      }

      // Insert raced and lost (UNIQUE conflict), but a concurrent retry-safe
      // lookup didn't find a row. This can only happen if the conflicting
      // row was deleted between the insert attempt and the lookup. Treat as
      // a genuine, if unusual, server error rather than silently retrying
      // the original insert (which would just conflict again).
      req.log.error({ ctx: 'idempotency_conflict_no_existing_row', idem });
      return reply.code(503).send({ error: 'db_unavailable' });
    }

    // Not a UNIQUE conflict - this is presumed to be a transient failure
    // (e.g. simulated via DB_FAIL_RATE, or a real busy/lock error). Retry
    // with backoff before giving up.
    try {
      const info = await retry(() => insertSignal(userId, type, payload, idem, t));

      return {
        id: info.lastInsertRowid,
        userId,
        type,
        payload: String(payload),
        idempotencyKey: idem,
        createdAt: t
      };
    } catch (e2) {
      if (idem && isUniqueConflict(e2)) {
        // The retried insert now hit a conflict (e.g. a concurrent request
        // succeeded in between our attempts). Resolve it the same way.
        try {
          const existing = await retry(() => getByIdemKey(idem));
          if (existing) return existing;
        } catch (lookupErr) {
          req.log.error({ err: lookupErr, ctx: 'getByIdemKey_after_retry_conflict' });
        }
      }

      req.log.error({ err: e2, ctx: 'insertSignal' });

      return reply.code(503).send({
        error: 'db_unavailable'
      });
    }
  }
}

export async function getSignals(req, reply) {
  const { userId, limit } = req.query || {};

  if (!userId) {
    return reply.code(400).send({
      error: 'missing_userId'
    });
  }

  // Fix: `Number(limit) || 20` treats limit=0 as falsy and silently
  // replaces it with the default (20), so a client explicitly asking for
  // zero results gets 20 instead. It also let negative numbers through
  // unchanged, which SQLite interprets as "no limit" - the opposite of
  // what a negative limit should mean. Parse explicitly instead.
  let lim = 20;
  if (limit !== undefined && limit !== null && limit !== '') {
    const n = Number(limit);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
      return reply.code(400).send({ error: 'invalid_limit' });
    }
    lim = n;
  }
  lim = Math.min(lim, 100);

  try {
    const rows = await retry(() => listSignals(userId, lim));

    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });

    return reply.code(503).send({
      error: 'db_unavailable'
    });
  }
}