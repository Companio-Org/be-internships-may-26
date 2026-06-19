import Database from 'better-sqlite3';

const db = new Database(process.env.DATABASE_URL || './signals.db');

// WAL mode for concurrency
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS signals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    userId TEXT NOT NULL,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    idempotencyKey TEXT UNIQUE,
    createdAt INTEGER NOT NULL
  );
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_user_created
  ON signals(userId, createdAt DESC);
`);

const FAIL_RATE = Number(process.env.DB_FAIL_RATE || 0);

function maybeFail() {
  if (Math.random() < FAIL_RATE) {
    throw new Error('simulated_db_failure');
  }
}

export function insertSignal(userId, type, payload, idem, createdAt) {
  maybeFail();

  const stmt = db.prepare(`
    INSERT INTO signals (userId, type, payload, idempotencyKey, createdAt)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(idempotencyKey) DO NOTHING
  `);

  const info = stmt.run(userId, type, String(payload), idem, createdAt);

  if (info.changes > 0) {
    return info;
  }

  // fetch existing safely
  const existing = db.prepare(`
    SELECT * FROM signals WHERE idempotencyKey = ?
  `).get(idem);

  return {
    lastInsertRowid: existing.id
  };
}

export function getByIdemKey(idem) {
  maybeFail();

  return db.prepare(`
    SELECT * FROM signals WHERE idempotencyKey = ?
  `).get(idem);
}

export function listSignals(userId, limit) {
  maybeFail();

  return db.prepare(`
    SELECT * FROM signals
    WHERE userId = ?
    ORDER BY createdAt DESC
    LIMIT ?
  `).all(userId, limit);
}