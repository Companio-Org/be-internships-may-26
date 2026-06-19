import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

// Enable WAL mode for better concurrent read performance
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

// failure simulation
function maybeFail() {
  const rate = Number(process.env.DB_FAIL_RATE || 0);
  if (rate > 0 && Math.random() < rate) {
    const err = new Error('simulated_db_failure');
    err.code = 'SQLITE_BUSY';
    throw err;
  }
}

// Retry helper: exponential backoff with jitter
// Only retries transient errors (SQLITE_BUSY / simulated_db_failure)
// Does NOT retry SQLITE_CONSTRAINT (unique violation — not transient)
export async function withRetry(fn, maxAttempts = 4, baseDelayMs = 100) {
  let attempt = 0;
  while (true) {
    try {
      return fn();
    } catch (err) {
      const isTransient =
        err.code === 'SQLITE_BUSY' ||
        err.message === 'simulated_db_failure';
      const isConstraint =
        err.code === 'SQLITE_CONSTRAINT' ||
        (err.message && err.message.includes('UNIQUE constraint failed'));

      // Never retry constraint violations
      if (isConstraint) throw err;

      attempt++;
      if (!isTransient || attempt >= maxAttempts) throw err;

      // Exponential backoff: 100ms, 200ms, 400ms + jitter
      const delay = baseDelayMs * Math.pow(2, attempt - 1) + Math.random() * 50;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

// Atomic insert-or-get using SQLite transaction.
// Uses INSERT OR IGNORE so a duplicate idempotency_key silently does nothing,
// then always SELECTs the row — whichever concurrent writer won.
// This eliminates the check-then-insert TOCTOU race entirely.
const insertOrIgnoreStmt = db.prepare(
  'INSERT OR IGNORE INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
);
const getByKeyStmt = db.prepare(
  'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE idempotency_key = ?'
);

const upsertTransaction = db.transaction((userId, type, payload, idemKey, nowMs) => {
  maybeFail();
  insertOrIgnoreStmt.run(userId, type, String(payload), idemKey, nowMs);
  return getByKeyStmt.get(idemKey);
});

// For requests WITH an idempotency key — atomic insert-or-get
export function upsertSignal(userId, type, payload, idemKey, nowMs) {
  return upsertTransaction(userId, type, payload, idemKey, nowMs);
}

// For requests WITHOUT an idempotency key — plain insert
export function insertSignal(userId, type, payload, idemKey, nowMs) {
  maybeFail();
  const stmt = db.prepare(
    'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
  );
  return stmt.run(userId, type, String(payload), idemKey || null, nowMs);
}

export function getByIdemKey(idemKey) {
  maybeFail();
  return getByKeyStmt.get(idemKey);
}

export function listSignals(userId, limit) {
  maybeFail();
  const stmt = db.prepare(
    'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
  );
  return stmt.all(userId, limit);
}
