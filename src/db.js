import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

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
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, window_start)
);
`);

function maybeFail() {
  const rate = Number(process.env.DB_FAIL_RATE || 0);
  if (rate > 0 && Math.random() < rate) {
    const err = new Error('simulated_db_failure');
    err.code = 'SQLITE_BUSY';
    throw err;
  }
}

const insertStmt = db.prepare(`
  INSERT INTO signals (user_id, type, payload, idempotency_key, created_at)
  VALUES (@userId, @type, @payload, @idemKey, @createdAt)
  ON CONFLICT(idempotency_key) DO NOTHING
  RETURNING id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt
`);

const getByIdemStmt = db.prepare(`
  SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt
  FROM signals WHERE idempotency_key = ?
`);

export function upsertSignal(userId, type, payload, idemKey, nowMs) {
  maybeFail();
  const row = insertStmt.get({
    userId,
    type,
    payload: String(payload),
    idemKey: idemKey || null,
    createdAt: nowMs,
  });
  if (row) return { row, created: true };
  const existing = getByIdemStmt.get(idemKey);
  return { row: existing, created: false };
}

export function getByIdemKey(idemKey) {
  maybeFail();
  return getByIdemStmt.get(idemKey);
}

export function listSignals(userId, limit) {
  maybeFail();
  const stmt = db.prepare(`
    SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt
    FROM signals WHERE user_id = ? ORDER BY created_at DESC LIMIT ?
  `);
  return stmt.all(userId, limit);
}

const WINDOW_MS = 60_000;

const rateLimitStmt = db.prepare(`
  INSERT INTO rate_limits (user_id, window_start, count)
  VALUES (?, ?, 1)
  ON CONFLICT(user_id, window_start) DO UPDATE SET count = count + 1
  RETURNING count
`);

export function consumeRateLimit(userId, limit, nowMs = Date.now()) {
  const windowStart = Math.floor(nowMs / WINDOW_MS) * WINDOW_MS;
  const { count } = rateLimitStmt.get(userId, windowStart);
  return {
    ok: count <= limit,
    remaining: Math.max(limit - count, 0),
    resetMs: windowStart + WINDOW_MS,
  };
}

export default db;