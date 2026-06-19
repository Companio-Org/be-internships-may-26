import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

// schema
try {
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
CREATE INDEX IF NOT EXISTS idx_idempotency_key ON signals(idempotency_key);

CREATE TABLE IF NOT EXISTS rate_limits (
  user_id TEXT PRIMARY KEY,
  request_count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_user ON rate_limits(user_id);
`);
} catch (e) {
  console.error('Schema creation failed:', e.message);
  throw e;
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

// Prepare insert statement at module level
const insertSignalStmt = db.prepare(
  'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
);
const insertOrIgnoreSignalStmt = db.prepare(
  'INSERT OR IGNORE INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
);
const getSignalByIdemStmt = db.prepare(
  'SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE idempotency_key = ?'
);

export function insertSignal(userId, type, payload, idemKey, nowMs) {
  maybeFail();
  
  // If idempotency key is provided, use atomic insert with retrieval
  if (idemKey) {
    // Try INSERT OR IGNORE (won't error, just won't insert if duplicate)
    insertOrIgnoreSignalStmt.run(userId, type, String(payload), idemKey, nowMs);
    // Then retrieve the signal (either newly inserted or pre-existing)
    const signal = getSignalByIdemStmt.get(idemKey);
    if (!signal) {
      throw new Error('Failed to insert or retrieve signal with idempotency key');
    }
    return { lastInsertRowid: signal.id };
  } else {
    // No idempotency key - just insert normally
    return insertSignalStmt.run(userId, type, String(payload), null, nowMs);
  }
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

// Prepare rate limit statements at module level for reuse
const getRateLimitStmt = db.prepare('SELECT request_count, window_start FROM rate_limits WHERE user_id = ?');
const insertRateLimitStmt = db.prepare('INSERT INTO rate_limits (user_id, request_count, window_start) VALUES (?, ?, ?)');
const incrementRateLimitStmt = db.prepare('UPDATE rate_limits SET request_count = request_count + 1 WHERE user_id = ?');
const updateWindowRateLimitStmt = db.prepare('UPDATE rate_limits SET request_count = 1, window_start = ? WHERE user_id = ?');

// Check and consume rate limit
export function checkAndConsumeRateLimit(userId, nowMs, limitPerMin) {
  maybeFail();
  const WINDOW_MS = 60_000;
  const windowStart = nowMs - WINDOW_MS;
  
  // Use transaction for atomic read-modify-write
  const transaction = db.transaction(() => {
    const getStmt = db.prepare('SELECT request_count, window_start FROM rate_limits WHERE user_id = ?');
    let entry = getStmt.get(userId);
    
    // First request or window expired
    if (!entry || entry.window_start < windowStart) {
      const upsertStmt = db.prepare('INSERT OR REPLACE INTO rate_limits (user_id, request_count, window_start) VALUES (?, 1, ?)');
      upsertStmt.run(userId, nowMs);
      return { ok: true, remaining: limitPerMin - 1, resetMs: nowMs + WINDOW_MS };
    }
    
    // Check if limit exceeded
    if (entry.request_count >= limitPerMin) {
      return { ok: false, remaining: 0, resetMs: entry.window_start + WINDOW_MS };
    }
    
    // Increment counter
    const incStmt = db.prepare('UPDATE rate_limits SET request_count = request_count + 1 WHERE user_id = ?');
    incStmt.run(userId);
    const newCount = entry.request_count + 1;
    
    return {
      ok: true,
      remaining: Math.max(limitPerMin - newCount, 0),
      resetMs: entry.window_start + WINDOW_MS
    };
  });
  
  return transaction();
}
