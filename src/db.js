import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

const dbPath = process.env.DATABASE_URL || "./data/signals.db";
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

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
  request_count INTEGER NOT NULL
);
`);

// failure simulation
function maybeFail() {
  const rate = Number(process.env.DB_FAIL_RATE || 0);
  if (rate > 0 && Math.random() < rate) {
    const err = new Error("simulated_db_failure");
    err.code = "SQLITE_BUSY";
    throw err;
  }
}

export async function executeWithRetry(fn, retries = 5, baseDelay = 50) {
  let attempt = 0;
  while (true) {
    try {
      return fn();
    } catch (err) {
      if (err.code === "SQLITE_BUSY" && attempt < retries) {
        attempt++;
        const backoff = baseDelay * Math.pow(2, attempt);
        const jitter = Math.random() * 50;
        await new Promise((resolve) => setTimeout(resolve, backoff + jitter));
      } else {
        throw err;
      }
    }
  }
}

export async function consumeRateLimit(userId, nowMs, rateLimitPerMin) {
  return executeWithRetry(() => {
    maybeFail();
    const stmt = db.prepare(`
      INSERT INTO rate_limits (user_id, window_start, request_count)
      VALUES (:userId, :nowMs, 1)
      ON CONFLICT(user_id) DO UPDATE SET
        request_count = CASE 
          WHEN :nowMs - window_start >= 60000 THEN 1 
          ELSE request_count + 1 
        END,
        window_start = CASE 
          WHEN :nowMs - window_start >= 60000 THEN :nowMs 
          ELSE window_start 
        END
      RETURNING window_start, request_count
    `);
    const row = stmt.get({ userId, nowMs });
    const count = row.request_count;
    const wStart = row.window_start;
    const ok = count <= rateLimitPerMin;
    const remaining = Math.max(rateLimitPerMin - count, 0);
    const resetMs = wStart + 60000;
    return { ok, remaining, resetMs };
  });
}

export async function insertSignal(userId, type, payload, idemKey, nowMs) {
  try {
    return await executeWithRetry(() => {
      maybeFail();
      const stmt = db.prepare(
        "INSERT INTO signals (user_id, type, payload, idempotency_key, created_at) VALUES (?,?,?,?,?)",
      );
      return stmt.run(userId, type, String(payload), idemKey || null, nowMs);
    });
  } catch (err) {
    if (
      idemKey &&
      err.code === "SQLITE_CONSTRAINT" &&
      err.message.includes("UNIQUE constraint failed")
    ) {
      const existing = await getByIdemKey(idemKey);
      if (existing) {
        return { isDuplicate: true, record: existing };
      }
    }
    throw err;
  }
}

export async function getByIdemKey(idemKey) {
  return executeWithRetry(() => {
    maybeFail();
    const stmt = db.prepare(
      "SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE idempotency_key = ?",
    );
    return stmt.get(idemKey);
  });
}

export async function listSignals(userId, limit) {
  return executeWithRetry(() => {
    maybeFail();
    const stmt = db.prepare(
      "SELECT id, user_id as userId, type, payload, idempotency_key as idempotencyKey, created_at as createdAt FROM signals WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
    );
    return stmt.all(userId, limit);
  });
}
