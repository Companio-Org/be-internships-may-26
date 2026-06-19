import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

db.pragma('journal_mode = WAL');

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

// --- failure simulation ---

function maybeFail() {
  const rate = Number(process.env.DB_FAIL_RATE || 0);
  if (rate > 0 && Math.random() < rate) {
    const err = new Error('simulated_db_failure');
    err.code = 'SQLITE_BUSY';
    throw err;
  }
}

// --- retry with exponential backoff + jitter ---

const TRANSIENT_CODES = new Set(['SQLITE_BUSY', 'SQLITE_LOCKED']);

function isTransient(err) {
  return TRANSIENT_CODES.has(err.code);
}

/**
 * Retries `fn` on transient DB errors with exponential backoff + full jitter.
 * Non-transient errors (e.g. constraint violations) are thrown immediately.
 */
export async function withRetry(fn, { maxRetries = 5, baseDelayMs = 50, maxDelayMs = 2000 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return fn();
    } catch (err) {
      lastErr = err;
      if (!isTransient(err) || attempt === maxRetries) throw err;

      const delay = Math.min(baseDelayMs * Math.pow(2, attempt), maxDelayMs);
      await new Promise((r) => setTimeout(r, Math.random() * delay));
    }
  }
  throw lastErr;
}

// --- atomic upsert (idempotency) ---

// INSERT OR IGNORE + SELECT in one transaction avoids check-then-insert races.
const upsertTransaction = db.transaction((userId, type, payload, idemKey, nowMs) => {
  const info = db.prepare(
    `INSERT OR IGNORE INTO signals (user_id, type, payload, idempotency_key, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(userId, type, String(payload), idemKey, nowMs);

  const row = db.prepare(
    `SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey,
            created_at as createdAt
     FROM signals WHERE idempotency_key = ?`
  ).get(idemKey);

  return { row, created: info.changes === 1 };
});

/** Atomic insert-or-return-existing with retry. */
export async function upsertSignal(userId, type, payload, idemKey, nowMs) {
  return withRetry(() => {
    maybeFail();
    return upsertTransaction(userId, type, payload, idemKey, nowMs);
  });
}

// --- standard insert (no idempotency key) ---

export async function insertSignal(userId, type, payload, nowMs) {
  return withRetry(() => {
    maybeFail();
    const info = db.prepare(
      'INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)'
    ).run(userId, type, String(payload), null, nowMs);
    return {
      id: info.lastInsertRowid,
      userId,
      type,
      payload: String(payload),
      idempotencyKey: null,
      createdAt: nowMs,
    };
  });
}

// --- queries ---

export async function getByIdemKey(idemKey) {
  return withRetry(() => {
    maybeFail();
    return db.prepare(
      `SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey,
              created_at as createdAt
       FROM signals WHERE idempotency_key = ?`
    ).get(idemKey);
  });
}

export async function listSignals(userId, limit) {
  return withRetry(() => {
    maybeFail();
    return db.prepare(
      `SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey,
              created_at as createdAt
       FROM signals WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`
    ).all(userId, limit);
  });
}

export function closeDb() { db.close(); }

export { db };
