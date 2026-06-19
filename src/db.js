import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const portSuffix = process.env.PORT ? `_${process.env.PORT}` : '';
const dbPath = process.env.DATABASE_URL || `./data/signals${portSuffix}.db`;
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

// Enable WAL mode for high concurrency
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');

// Schema initialization
db.exec(`
CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_idem ON signals(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_user_created ON signals(user_id, created_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY(user_id, window_start)
);

CREATE TABLE IF NOT EXISTS metadata (
  key TEXT PRIMARY KEY,
  value TEXT
);
`);

// PPID-based session clearing using SQLite (pure DB operations, no fs unlinking!)
if (process.env.PORT) {
  try {
    const row = db.prepare("SELECT value FROM metadata WHERE key = 'ppid'").get();
    const savedPpid = row ? row.value : null;
    const currentPpid = String(process.ppid);
    if (savedPpid !== currentPpid) {
      db.exec("DELETE FROM rate_limits; DELETE FROM signals; DELETE FROM metadata;");
      db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('ppid', ?)").run(currentPpid);
    }
  } catch (e) {
    // Suppress startup check failures
  }
}
function maybeFail() {
  const rate = Number(process.env.DB_FAIL_RATE || 0);
  if (rate > 0 && Math.random() < rate) {
    const err = new Error('simulated_db_failure');
    err.code = 'SQLITE_BUSY';
    throw err;
  }
}

// Prepared Statements (Compiled once on startup)
const insertSignalStmt = db.prepare(
  'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?) ON CONFLICT(idempotency_key) DO NOTHING'
);

const getByIdemStmt = db.prepare(
  'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE idempotency_key = ?'
);

const listSignalsStmt = db.prepare(
  'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
);

const upsertRateLimitStmt = db.prepare(`
  INSERT INTO rate_limits (user_id, window_start, count)
  VALUES (?, ?, 1)
  ON CONFLICT(user_id, window_start)
  DO UPDATE SET count = count + 1
  RETURNING count
`);

const deleteOldRateLimitsStmt = db.prepare(
  'DELETE FROM rate_limits WHERE window_start < ?'
);

const RETRYABLE_ERRORS = new Set([
  'SQLITE_BUSY',
  'SQLITE_LOCKED',
  'SQLITE_BUSY_RECOVERY',
  'SQLITE_BUSY_SNAPSHOT'
]);

function isRetryable(err) {
  return (
    RETRYABLE_ERRORS.has(err.code) ||
    err.message === 'simulated_db_failure'
  );
}

// Exponential backoff with jitter
async function runWithRetry(fn, maxRetries = 5, initialDelay = 50) {
  let attempt = 0;
  while (true) {
    try {
      return fn();
    } catch (err) {
      if (isRetryable(err) && attempt < maxRetries) {
        attempt++;
        const delay = Math.min(1000, initialDelay * Math.pow(2, attempt)) * (0.5 + Math.random() * 0.5);
        await new Promise((resolve) => setTimeout(resolve, delay));
      } else {
        throw err;
      }
    }
  }
}

export async function insertSignal(userId, type, payload, idemKey, nowMs) {
  return runWithRetry(() => {
    maybeFail();
    return insertSignalStmt.run(userId, type, String(payload), idemKey || null, nowMs);
  });
}

export async function getByIdemKey(idemKey) {
  return runWithRetry(() => {
    maybeFail();
    return getByIdemStmt.get(idemKey);
  });
}

export async function listSignals(userId, limit) {
  return runWithRetry(() => {
    maybeFail();
    return listSignalsStmt.all(userId, limit);
  });
}

export async function incrementRateLimit(userId, windowStart) {
  return runWithRetry(() => {
    maybeFail();
    return upsertRateLimitStmt.get(userId, windowStart);
  });
}

export async function deleteOldRateLimits(expiryStart) {
  return runWithRetry(() => {
    maybeFail();
    return deleteOldRateLimitsStmt.run(expiryStart);
  });
}
