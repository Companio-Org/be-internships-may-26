import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

db.pragma('journal_mode = WAL');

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
`);

db.exec(`
CREATE TABLE IF NOT EXISTS rate_limits (
  user_id TEXT NOT NULL,
  window_key TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, window_key)
);
`);

export function getDb() {
  return db;
}

// failure simulation
function maybeFail() {
  const rate = Number(process.env.DB_FAIL_RATE || 0);
  if (rate > 0 && Math.random() < rate) {
    const err = new Error('simulated_db_failure');
    err.code = 'SQLITE_BUSY';
    throw err;
  }
}

// retry with exponential backoff + jitter, only for transient errors
export function withRetry(fn, maxRetries = 3) {
  let attempt = 0;
  while (true) {
    try {
      return fn();
    } catch (err) {
      const isTransient =
        err.code === 'SQLITE_BUSY' ||
        err.message === 'simulated_db_failure';

      if (!isTransient || attempt >= maxRetries) throw err;

      attempt++;
      const baseMs = 50 * Math.pow(2, attempt - 1);
      const jitter = Math.random() * baseMs;
      blockingSleep(baseMs + jitter);
    }
  }
}

// better-sqlite3 is sync, so we need a sync sleep for retries
function blockingSleep(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {}
}

// try to insert, if idempotency_key conflicts then return existing row
export function upsertSignal(userId, type, payload, idemKey, nowMs) {
  maybeFail();

  if (!idemKey) {
    const info = db.prepare(
      'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
    ).run(userId, type, String(payload), null, nowMs);
    return {
      id: Number(info.lastInsertRowid),
      userId, type, payload: String(payload),
      idempotencyKey: null, createdAt: nowMs, existed: false,
    };
  }

  const insertStmt = db.prepare(
    'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
  );
  const selectStmt = db.prepare(
    'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE idempotency_key = ?'
  );

  try {
    const info = insertStmt.run(userId, type, String(payload), idemKey, nowMs);
    return {
      id: Number(info.lastInsertRowid),
      userId, type, payload: String(payload),
      idempotencyKey: idemKey, createdAt: nowMs, existed: false,
    };
  } catch (err) {
    // UNIQUE constraint = key already exists, just fetch and return it
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || (err.message && err.message.includes('UNIQUE constraint failed'))) {
      const existing = selectStmt.get(idemKey);
      if (existing) {
        existing.id = Number(existing.id);
        existing.existed = true;
        return existing;
      }
    }
    throw err;
  }
}

export function insertSignal(userId, type, payload, idemKey, nowMs) {
  return upsertSignal(userId, type, payload, idemKey, nowMs);
}

export function getByIdemKey(idemKey) {
  maybeFail();
  return db.prepare(
    'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE idempotency_key = ?'
  ).get(idemKey);
}

export function listSignals(userId, limit) {
  maybeFail();
  return db.prepare(
    'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
  ).all(userId, limit);
}
