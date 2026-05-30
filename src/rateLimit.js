/**
 * Rate Limiter — sliding window (1-minute fixed buckets) backed by SQLite.
 *
 * Uses an atomic INSERT OR REPLACE + RETURNING so concurrent requests on
 * a single instance never race. For multi-instance safety, see SCALE.md
 * (replace with Redis + Lua atomic script).
 */

import { getDb, maybeFailDb } from "./db.js";

const WINDOW_MS = 60_000; // 1 minute

function windowStart() {
  return Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS;
}

/**
 * Check and increment the rate limit counter for a userId.
 * @returns {{ allowed: boolean, current: number, limit: number }}
 */
export function checkRateLimit(userId) {
  const db = getDb();
  maybeFailDb();

  const limit = parseInt(process.env.RATE_LIMIT_PER_MIN || "5", 10);
  const ws = windowStart();

  // Atomic transaction: prune old buckets + upsert current.
  const run = db.transaction(() => {
    // Prune buckets older than 1 window
    db.prepare(
      `DELETE FROM rate_limit_buckets WHERE window_start < ?`
    ).run(ws - WINDOW_MS);

    // Read current count first (before incrementing)
    const row = db
      .prepare(
        `SELECT count FROM rate_limit_buckets WHERE user_id = ? AND window_start = ?`
      )
      .get(userId, ws);

    const current = row ? row.count : 0;

    if (current >= limit) {
      // Already at limit — do not increment
      return { allowed: false, current: limit, limit };
    }

    // Increment (or create) the bucket
    db.prepare(`
      INSERT INTO rate_limit_buckets (user_id, window_start, count)
      VALUES (?, ?, 1)
      ON CONFLICT(user_id, window_start) DO UPDATE SET count = count + 1
    `).run(userId, ws);

    return { allowed: true, current: current + 1, limit };
  });

  return run();
}
