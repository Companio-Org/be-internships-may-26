import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

// Enable WAL mode for better concurrent read/write performance
db.pragma('journal_mode = WAL');

// Schema -- idempotency_key has a UNIQUE constraint enforced at the DB level
// to prevent duplicate inserts even under concurrent requests.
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

// -------------------------------------------------------------------
// Retry / backoff configuration
// -------------------------------------------------------------------
const MAX_RETRIES = 3;
const BASE_DELAY_MS = 50;

/**
 * Simulated DB failure based on DB_FAIL_RATE env var.
 * Throws an error that mimics a transient SQLite failure.
 */
function maybeFail() {
  const rate = Number(process.env.DB_FAIL_RATE || 0);
  if (rate > 0 && Math.random() < rate) {
    const err = new Error('simulated_db_failure');
    err.code = 'SQLITE_BUSY';
    throw err;
  }
}

/**
 * Sleep for a given number of milliseconds.
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Exponential backoff with full jitter.
 * delay = random(0, BASE_DELAY_MS * 2^attempt)
 */
function jitteredDelay(attempt) {
  const cap = BASE_DELAY_MS * Math.pow(2, attempt);
  return Math.floor(Math.random() * cap);
}

/**
 * Execute a synchronous DB operation with retry + exponential backoff + jitter.
 * Only retries on transient errors (SQLITE_BUSY, SQLITE_LOCKED, simulated failures).
 *
 * @param {Function} fn  - synchronous function that performs the DB operation
 * @returns {*}          - return value of fn
 */
export async function withRetry(fn) {
  let lastError;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return fn();
    } catch (err) {
      lastError = err;
      const isTransient =
        err.code === 'SQLITE_BUSY' ||
        err.code === 'SQLITE_LOCKED' ||
        err.message === 'simulated_db_failure';
      if (!isTransient || attempt === MAX_RETRIES) {
        throw err;
      }
      await sleep(jitteredDelay(attempt));
    }
  }
  throw lastError;
}

// -------------------------------------------------------------------
// Prepared statements (created once, reused per call)
// -------------------------------------------------------------------
const stmtInsert = db.prepare(
  'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
);

const stmtGetByIdem = db.prepare(
  'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE idempotency_key = ?'
);

const stmtList = db.prepare(
  'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
);

/**
 * Atomically insert a signal or return the existing one if the
 * idempotency key already exists.
 *
 * Uses INSERT OR IGNORE + subsequent SELECT to avoid check-then-insert
 * races.  The UNIQUE constraint on idempotency_key guarantees no
 * duplicates at the DB level.
 */
export function insertSignal(userId, type, payload, idemKey, nowMs) {
  maybeFail();

  if (idemKey) {
    // Atomic upsert pattern: attempt insert, ignore constraint violation,
    // then always SELECT the row.  This is safe against concurrent
    // requests with the same idempotency key.
    const stmtInsertOrIgnore = db.prepare(
      'INSERT OR IGNORE INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
    );
    const info = stmtInsertOrIgnore.run(userId, type, String(payload), idemKey, nowMs);

    if (info.changes === 0) {
      // Row already existed -- return the original
      const existing = stmtGetByIdem.get(idemKey);
      return { ...existing, _existed: true };
    }

    return {
      lastInsertRowid: info.lastInsertRowid,
      changes: info.changes,
      _existed: false,
    };
  }

  // No idempotency key -- plain insert
  const info = stmtInsert.run(userId, type, String(payload), null, nowMs);
  return { lastInsertRowid: info.lastInsertRowid, changes: info.changes, _existed: false };
}

export function getByIdemKey(idemKey) {
  maybeFail();
  return stmtGetByIdem.get(idemKey);
}

export function listSignals(userId, limit) {
  maybeFail();
  return stmtList.all(userId, limit);
}

/**
 * Close the database.  Useful for clean shutdown in tests.
 */
export function closeDb() {
  db.close();
}
