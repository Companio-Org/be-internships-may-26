import { createOrGetSignal, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs() {
  return Date.now();
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientDbError(err) {
  return err?.code === 'SQLITE_BUSY' ||
    err?.code === 'SQLITE_LOCKED' ||
    err?.message === 'simulated_db_failure';
}

async function withDbRetry(operation, attempts = 4) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return operation();
    } catch (err) {
      lastError = err;
      if (!isTransientDbError(err) || attempt === attempts - 1) throw err;
      const baseDelay = 20 * (2 ** attempt);
      const jitter = Math.floor(Math.random() * 20);
      await sleep(baseDelay + jitter);
    }
  }
  throw lastError;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function sanitizeLimit(limit) {
  if (typeof limit === 'undefined') return DEFAULT_LIMIT;
  const parsed = Number(limit);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_LIMIT;
  return Math.min(parsed, MAX_LIMIT);
}

export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};
  if (!isNonEmptyString(userId) || !isNonEmptyString(type) || !isNonEmptyString(payload)) {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  try {
    const checkedAt = nowMs();
    const { ok, remaining, resetMs } = await withDbRetry(() => checkAndConsume(userId, checkedAt));
    if (!ok) {
      const retryAfter = Math.max(1, Math.ceil((resetMs - nowMs()) / 1000));
      return reply
        .header('Retry-After', String(retryAfter))
        .code(429)
        .send({ error: 'rate_limited', remaining, resetMs });
    }

    const t = nowMs();
    const { signal, created } = await withDbRetry(() => createOrGetSignal(userId, type, payload, idem, t));
    return reply.code(created ? 201 : 200).send(signal);
  } catch (e) {
    req.log.error({ err: e, ctx: 'postSignal' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}

export async function getSignals(req, reply) {
  const { userId, limit } = req.query || {};
  if (!userId) return reply.code(400).send({ error: 'missing_userId' });
  const lim = sanitizeLimit(limit);
  try {
    const rows = await withDbRetry(() => listSignals(userId, lim));
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}
