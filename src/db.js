import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

// WAL mode: better concurrent read/write performance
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

CREATE TABLE IF NOT EXISTS rate_limits (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id   TEXT NOT NULL,
  timestamp INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rl_user_ts ON rate_limits(user_id, timestamp);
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

// Expose the db instance for the rate limiter
export function getRateLimitDb() {
  return db;
}

/**
 * Atomic upsert: insert a new signal or return the existing one if the
 * idempotency_key already exists. UNIQUE constraint is the serialisation point
 * for concurrent requests — only one insert wins, all others get the same row.
 *
 * Returns { row, created } where created=false means idempotent replay.
 */
export function upsertSignal(userId, type, payload, idemKey, nowMs) {
  maybeFail();

  if (!idemKey) {
    // No idempotency key — simple insert, always creates a new row
    const stmt = db.prepare(
      'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,NULL,?)'
    );
    const info = stmt.run(userId, type, String(payload), nowMs);
    return {
      row: { id: info.lastInsertRowid, userId, type, payload: String(payload), idempotencyKey: null, createdAt: nowMs },
      created: true,
    };
  }

  // Atomic: try insert; on UNIQUE conflict return the existing row
  const txn = db.transaction(() => {
    try {
      const stmt = db.prepare(
        'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
      );
      const info = stmt.run(userId, type, String(payload), idemKey, nowMs);
      return {
        row: { id: info.lastInsertRowid, userId, type, payload: String(payload), idempotencyKey: idemKey, createdAt: nowMs },
        created: true,
      };
    } catch (e) {
      if (e.message && e.message.includes('UNIQUE constraint failed')) {
        // Already exists — return existing row (idempotent replay)
        const existing = db
          .prepare(
            'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE idempotency_key = ?'
          )
          .get(idemKey);
        return { row: existing, created: false };
      }
      throw e; // re-throw non-constraint errors (will be caught by withRetry)
    }
  });

  return txn();
}

export function getByIdemKey(idemKey) {
  maybeFail();
  const stmt = db.prepare(
    'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE idempotency_key = ?'
  );
  return stmt.get(idemKey);
}

export function listSignals(userId, limit) {
  maybeFail();
  const stmt = db.prepare(
    'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
  );
  return stmt.all(userId, limit);
}

// Keep original insertSignal for backward-compatibility with existing tests
export function insertSignal(userId, type, payload, idemKey, nowMs) {
  maybeFail();
  const stmt = db.prepare(
    'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
  );
  return stmt.run(userId, type, String(payload), idemKey || null, nowMs);
}
