import Database from "better-sqlite3";
import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import "dotenv/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DB_PATH =
  process.env.DATABASE_URL ||
  path.join(__dirname, "..", "data", "signals.db");

let _db = null;

export function getDb() {
  if (_db) return _db;

  _db = new Database(DB_PATH);
  _db.pragma("journal_mode = WAL");
  _db.pragma("synchronous = NORMAL");
  _db.pragma("foreign_keys = ON");

  _db.exec(`
    CREATE TABLE IF NOT EXISTS signals (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL,
      type        TEXT NOT NULL,
      payload     TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      created_at  INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_signals_user_id ON signals(user_id);
    CREATE INDEX IF NOT EXISTS idx_signals_created_at ON signals(created_at);

    CREATE TABLE IF NOT EXISTS rate_limit_buckets (
      user_id     TEXT NOT NULL,
      window_start INTEGER NOT NULL,
      count        INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, window_start)
    );
  `);

  return _db;
}

/**
 * Simulate DB failure based on DB_FAIL_RATE env variable.
 * DB_FAIL_RATE=0.3 means 30% of DB operations throw.
 */
export function maybeFailDb() {
  const failRate = parseFloat(process.env.DB_FAIL_RATE || "0");
  if (failRate > 0 && Math.random() < failRate) {
    throw new Error("Simulated DB failure");
  }
}
