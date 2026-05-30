/**
 * Signals service.
 *
 * Idempotency: uses a UNIQUE constraint on idempotency_key and an
 * INSERT OR IGNORE pattern to prevent duplicates. Concurrent requests
 * with the same key both attempt the insert; only one succeeds (SQLite
 * serialises writes). Both callers then SELECT the existing row and
 * return identical 200 responses — no check-then-insert race.
 *
 * Retry/backoff: wraps DB operations in withRetry(), which retries up
 * to MAX_RETRIES times with exponential backoff + jitter on any error.
 * Since inserts are idempotent, retrying is safe and won't duplicate rows.
 */

import { randomUUID } from "crypto";
import { getDb, maybeFailDb } from "./db.js";

const MAX_RETRIES = 4;
const BASE_DELAY_MS = 50;

/**
 * Exponential backoff with full jitter.
 * delay = random(0, min(cap, base * 2^attempt))
 */
function backoffMs(attempt) {
  const cap = 2000;
  const exp = Math.min(cap, BASE_DELAY_MS * 2 ** attempt);
  return Math.floor(Math.random() * exp);
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Retry wrapper with exponential backoff + jitter.
 * @template T
 * @param {() => T} fn
 * @returns {Promise<T>}
 */
async function withRetry(fn) {
  let lastErr;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      maybeFailDb(); // honour DB_FAIL_RATE simulation
      return fn();
    } catch (err) {
      lastErr = err;
      if (attempt < MAX_RETRIES) {
        await sleep(backoffMs(attempt));
      }
    }
  }
  throw lastErr;
}

/**
 * Create a new signal.
 *
 * @param {{ userId: string, type: string, payload: string }} body
 * @param {string|null} idempotencyKey
 * @returns {Promise<{ signal: object, created: boolean }>}
 */
export async function createSignal(body, idempotencyKey) {
  const { userId, type, payload } = body;

  return withRetry(() => {
    const db = getDb();

    // If an idempotency key was provided, attempt an idempotent insert.
    if (idempotencyKey) {
      const existing = db
        .prepare(
          `SELECT * FROM signals WHERE idempotency_key = ?`
        )
        .get(idempotencyKey);

      if (existing) {
        return { signal: existing, created: false };
      }

      // INSERT OR IGNORE: if two concurrent requests race here, only one
      // row is committed (UNIQUE constraint). Both then fall through to
      // the SELECT below.
      const id = randomUUID();
      const createdAt = Date.now();

      db.prepare(`
        INSERT OR IGNORE INTO signals
          (id, user_id, type, payload, idempotency_key, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, userId, type, payload, idempotencyKey, createdAt);

      // Re-fetch — works whether this request won the race or not.
      const row = db
        .prepare(`SELECT * FROM signals WHERE idempotency_key = ?`)
        .get(idempotencyKey);

      return { signal: row, created: row.id === id };
    }

    // No idempotency key — always insert a new row.
    const id = randomUUID();
    const createdAt = Date.now();

    db.prepare(`
      INSERT INTO signals (id, user_id, type, payload, idempotency_key, created_at)
      VALUES (?, ?, ?, ?, NULL, ?)
    `).run(id, userId, type, payload, createdAt);

    return {
      signal: db.prepare(`SELECT * FROM signals WHERE id = ?`).get(id),
      created: true,
    };
  });
}

/**
 * List signals for a userId.
 *
 * @param {string} userId
 * @param {number} limit
 * @returns {Promise<object[]>}
 */
export async function listSignals(userId, limit = 20) {
  return withRetry(() => {
    const db = getDb();
    return db
      .prepare(
        `SELECT * FROM signals WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`
      )
      .all(userId, Math.min(limit, 100));
  });
}
