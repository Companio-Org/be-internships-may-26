import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

const failSequence = (process.env.DB_FAIL_SEQUENCE || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

// schema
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

CREATE TABLE IF NOT EXISTS rate_limits (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (user_id, window_start)
);
`);

// failure simulation
function maybeFail() {
  const nextFailure = failSequence.shift();
  if (nextFailure === '1' || nextFailure === 'true') {
    const err = new Error('simulated_db_failure');
    err.code = 'SQLITE_BUSY';
    throw err;
  }

  const rate = Number(process.env.DB_FAIL_RATE || 0);
  if (rate > 0 && Math.random() < rate) {
    const err = new Error('simulated_db_failure');
    err.code = 'SQLITE_BUSY';
    throw err;
  }
}

const selectSignalById = db.prepare(
  'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE id = ?'
);
const selectSignalByIdemKey = db.prepare(
  'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE idempotency_key = ?'
);
const insertSignalStmt = db.prepare(
  'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
);
const insertSignalOnceStmt = db.prepare(
  'INSERT OR IGNORE INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
);
const listSignalsStmt = db.prepare(
  'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?'
);
const ensureRateLimitStmt = db.prepare(
  'INSERT OR IGNORE INTO rate_limits (user_id, window_start, count) VALUES (?, ?, 0)'
);
const incrementRateLimitStmt = db.prepare(
  'UPDATE rate_limits SET count = count + 1 WHERE user_id = ? AND window_start = ?'
);
const selectRateLimitStmt = db.prepare(
  'SELECT count FROM rate_limits WHERE user_id = ? AND window_start = ?'
);

const createSignalTxn = db.transaction((userId, type, payload, idemKey, nowMs) => {
  const normalizedPayload = String(payload);
  if (!idemKey) {
    const info = insertSignalStmt.run(userId, type, normalizedPayload, null, nowMs);
    return { signal: selectSignalById.get(info.lastInsertRowid), created: true };
  }

  const info = insertSignalOnceStmt.run(userId, type, normalizedPayload, idemKey, nowMs);
  return { signal: selectSignalByIdemKey.get(idemKey), created: info.changes === 1 };
});

const consumeRateLimitTxn = db.transaction((userId, windowStart) => {
  ensureRateLimitStmt.run(userId, windowStart);
  incrementRateLimitStmt.run(userId, windowStart);
  return selectRateLimitStmt.get(userId, windowStart);
});

export function createOrGetSignal(userId, type, payload, idemKey, nowMs) {
  maybeFail();
  return createSignalTxn(userId, type, payload, idemKey || null, nowMs);
}

export function listSignals(userId, limit) {
  maybeFail();
  return listSignalsStmt.all(userId, limit);
}

export function consumeRateLimit(userId, windowStart) {
  maybeFail();
  const row = consumeRateLimitTxn(userId, windowStart);
  return row.count;
}
