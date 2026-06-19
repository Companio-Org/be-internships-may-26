import Database from 'better-sqlite3';

const db = new Database(':memory:');

// Create table with UNIQUE idempotency key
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

// Simulate DB failures
const FAIL_RATE = Number(process.env.DB_FAIL_RATE || 0);

function maybeFail() {
  if (Math.random() < FAIL_RATE) {
    throw new Error('simulated_db_failure');
  }
}

// Insert signal (atomic via DB constraint)
export function insertSignal(userId, type, payload, idem, createdAt) {
  maybeFail();

  const stmt = db.prepare(`
    INSERT INTO signals (userId, type, payload, idempotencyKey, createdAt)
    VALUES (?, ?, ?, ?, ?)
  `);

  return stmt.run(userId, type, String(payload), idem, createdAt);
}

// Get by idempotency key
export function getByIdemKey(idem) {
  maybeFail();

  const stmt = db.prepare(`
    SELECT * FROM signals WHERE idempotencyKey = ?
  `);

  return stmt.get(idem);
}

// List signals
export function listSignals(userId, limit) {
  maybeFail();

  const stmt = db.prepare(`
    SELECT * FROM signals
    WHERE userId = ?
    ORDER BY createdAt DESC
    LIMIT ?
  `);

  return stmt.all(userId, limit);
}