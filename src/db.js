import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || './data/signals.db';

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);

db.exec(`
CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_created
ON signals(user_id, created_at);
`);

function maybeFail() {
  const rate = Number(process.env.DB_FAIL_RATE || 0);

  if (rate > 0 && Math.random() < rate) {
    const err = new Error('simulated_db_failure');
    err.code = 'SQLITE_BUSY';
    throw err;
  }
}

export async function retryOperation(fn, retries = 3) {
  let lastError;

  for (let i = 0; i < retries; i++) {
    try {
      return fn();
    } catch (err) {
      lastError = err;

      await new Promise(resolve =>
        setTimeout(resolve, 100 * Math.pow(2, i))
      );
    }
  }

  throw lastError;
}

export async function insertSignal(
  userId,
  type,
  payload,
  idemKey,
  nowMs
) {
  return retryOperation(() => {
    maybeFail();

    const stmt = db.prepare(`
      INSERT INTO signals
      (user_id, type, payload, idempotency_key, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    return stmt.run(
      userId,
      type,
      String(payload),
      idemKey || null,
      nowMs
    );
  });
}

export async function getByIdemKey(idemKey) {
  return retryOperation(() => {
    maybeFail();

    return db.prepare(`
      SELECT
        id,
        user_id as userId,
        type,
        payload,
        idempotency_key as idempotencyKey,
        created_at as createdAt
      FROM signals
      WHERE idempotency_key = ?
    `).get(idemKey);
  });
}

export async function listSignals(userId, limit) {
  return retryOperation(() => {
    maybeFail();

    return db.prepare(`
      SELECT
        id,
        user_id as userId,
        type,
        payload,
        idempotency_key as idempotencyKey,
        created_at as createdAt
      FROM signals
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT ?
    `).all(userId, limit);
  });
}