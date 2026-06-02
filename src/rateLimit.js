// DB-backed rate limiter — stores counters in SQLite so it works across instances.
// At scale, swap this for Redis INCR + EXPIRE (same idea, faster).

import { getDb } from './db.js';

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

export function checkAndConsume(userId, nowMs = Date.now()) {
  const db = getDb();

  // fixed window keyed by minute boundary
  const windowStart = Math.floor(nowMs / WINDOW_MS) * WINDOW_MS;
  const windowKey = String(windowStart);

  // atomic upsert — one statement, no race possible
  const row = db.prepare(`
    INSERT INTO rate_limits (user_id, window_key, count)
    VALUES (?, ?, 1)
    ON CONFLICT(user_id, window_key)
    DO UPDATE SET count = count + 1
    RETURNING count
  `).get(userId, windowKey);

  const count = row.count;
  return {
    ok: count <= RATE,
    remaining: Math.max(RATE - count, 0),
    resetMs: windowStart + WINDOW_MS,
  };
}
