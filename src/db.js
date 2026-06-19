import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

// Enable WAL mode for high-performance concurrent reads and writes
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
  user_id TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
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

// Non-blocking retry wrapper with exponential backoff and random jitter.
// This is asynchronous so that wait cycles yield to the Node event loop.
export async function runWithRetry(fn, maxRetries = 10, baseDelay = 10) {
  let attempt = 0;
  while (true) {
    try {
      return fn();
    } catch (err) {
      if (err.code === 'SQLITE_BUSY' && attempt < maxRetries) {
        attempt++;
        const delay = baseDelay * Math.pow(2, attempt - 1);
        const jitter = Math.random() * delay;
        await new Promise((resolve) => setTimeout(resolve, jitter));
      } else {
        throw err;
      }
    }
  }
}

// Atomic rate limiting update inside a SQLite transaction
export function updateRateLimit(userId, nowMs, windowMs) {
  maybeFail();
  return db.transaction(() => {
    let row = db.prepare('SELECT window_start, count FROM rate_limits WHERE user_id = ?').get(userId);
    if (!row || nowMs - row.window_start >= windowMs) {
      row = { window_start: nowMs, count: 1 };
      db.prepare('INSERT OR REPLACE INTO rate_limits (user_id, window_start, count) VALUES (?, ?, ?)')
        .run(userId, row.window_start, row.count);
    } else {
      row.count += 1;
      db.prepare('UPDATE rate_limits SET count = ? WHERE user_id = ?')
        .run(row.count, userId);
    }
    return row;
  })();
}

export function insertSignal(userId, type, payload, idemKey, nowMs) {
  maybeFail();
  const stmt = db.prepare(
    'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
  );
  return stmt.run(userId, type, String(payload), idemKey || null, nowMs);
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
