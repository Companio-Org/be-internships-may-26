import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

db.exec(`
CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_created ON signals(user_id, created_at);

CREATE TABLE IF NOT EXISTS rate_buckets (
  user_id TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
`);

const TRANSIENT = new Set(['SQLITE_BUSY', 'SQLITE_LOCKED']);

function maybeFail() {
  const rate = Number(process.env.DB_FAIL_RATE || 0);
  if (rate > 0 && Math.random() < rate) {
    const err = new Error('simulated_db_failure');
    err.code = 'SQLITE_BUSY';
    throw err;
  }
}

export function isTransientDbError(err) {
  return TRANSIENT.has(err?.code) || err?.message === 'simulated_db_failure';
}

export async function withDbRetry(fn, attempts = 5) {
  for (let i = 0; i < attempts; i++) {
    try {
      return fn();
    } catch (err) {
      if (!isTransientDbError(err) || i === attempts - 1) throw err;
      const delay = Math.min(50 * 2 ** i, 800) + Math.random() * 40;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

const selectSignal = db.prepare(`
  SELECT id, user_id as userId, type, payload,
         idempotency_key as idempotencyKey, created_at as createdAt
  FROM signals WHERE id = $id
`);

const selectByIdem = db.prepare(`
  SELECT id, user_id as userId, type, payload,
         idempotency_key as idempotencyKey, created_at as createdAt
  FROM signals WHERE idempotency_key = $idemKey
`);

export function getByIdemKey(idemKey) {
  maybeFail();
  return selectByIdem.get({ idemKey });
}

export function insertSignal(userId, type, payload, idemKey, nowMs) {
  maybeFail();
  const insert = db.prepare(`
    INSERT INTO signals (user_id, type, payload, idempotency_key, created_at)
    VALUES ($userId, $type, $payload, $idemKey, $nowMs)
    ON CONFLICT(idempotency_key) DO NOTHING
  `);
  const info = insert.run({
    userId,
    type,
    payload: String(payload),
    idemKey: idemKey || null,
    nowMs,
  });

  if (idemKey) {
    if (info.changes === 0) {
      const row = selectByIdem.get({ idemKey });
      if (row) return row;
    }
    return selectSignal.get({ id: info.lastInsertRowid });
  }

  return selectSignal.get({ id: info.lastInsertRowid });
}

export function listSignals(userId, limit) {
  maybeFail();
  const stmt = db.prepare(`
    SELECT id, user_id as userId, type, payload,
           idempotency_key as idempotencyKey, created_at as createdAt
    FROM signals WHERE user_id = $userId ORDER BY created_at DESC LIMIT $limit
  `);
  return stmt.all({ userId, limit });
}

const rateLimitTx = db.transaction((userId, nowMs, limit, windowMs) => {
  maybeFail();
  const row = db.prepare('SELECT window_start, count FROM rate_buckets WHERE user_id = $userId').get({ userId });
  let windowStart = nowMs;
  let count = 1;

  if (row && nowMs - row.window_start < windowMs) {
    windowStart = row.window_start;
    count = row.count + 1;
  }

  db.prepare(`
    INSERT INTO rate_buckets (user_id, window_start, count)
    VALUES ($userId, $windowStart, $count)
    ON CONFLICT(user_id) DO UPDATE SET window_start = excluded.window_start, count = excluded.count
  `).run({ userId, windowStart, count });

  return {
    ok: count <= limit,
    remaining: Math.max(limit - count, 0),
    resetMs: windowStart + windowMs,
  };
});

export function consumeRateLimit(userId, nowMs, limit, windowMs) {
  return rateLimitTx(userId, nowMs, limit, windowMs);
}
