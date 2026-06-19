/**
 * Sliding-window rate limiter backed by SQLite.
 *
 * Uses a dedicated `rate_limits` table. The entire check-and-consume
 * is wrapped in a single SQLite transaction, making it:
 *   - Atomic: no race conditions within a single SQLite process
 *   - Concurrency-safe: SQLite's write lock serialises concurrent calls
 *   - Persistent: survives process restarts (unlike in-memory Map)
 *   - Self-cleaning: expired entries are purged on each call
 *
 * Multi-instance note:
 *   SQLite in WAL mode allows multiple readers + one writer. For a single
 *   server binary this is fully safe. For true horizontal scaling (multiple
 *   OS processes sharing the same .db file), SQLite's file-level locking
 *   still serialises writers correctly, but throughput is limited by disk
 *   I/O. At scale, swap getRateLimitDb() for a Redis client using a
 *   sorted-set sliding window (documented in SCALE.md).
 */
import { getRateLimitDb } from './db.js';

const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;

/**
 * Atomically check and consume one rate-limit token for a user.
 *
 * @param {string} userId
 * @param {number} nowMs - Current time in ms (injectable for testing)
 * @returns {{ ok: boolean, remaining: number, resetMs: number }}
 */
export function checkAndConsume(userId, nowMs = Date.now()) {
  const db = getRateLimitDb();
  const windowStart = nowMs - WINDOW_MS;

  const txn = db.transaction(() => {
    // 1. Purge expired tokens for this user (keeps table small)
    db.prepare('DELETE FROM rate_limits WHERE user_id = ? AND timestamp < ?').run(userId, windowStart);

    // 2. Count tokens in the current sliding window
    const { cnt: currentCount } = db
      .prepare('SELECT COUNT(*) as cnt FROM rate_limits WHERE user_id = ? AND timestamp >= ?')
      .get(userId, windowStart);

    if (currentCount >= RATE) {
      // Window is full — compute reset time from the oldest token in the window
      const oldest = db
        .prepare('SELECT MIN(timestamp) as ts FROM rate_limits WHERE user_id = ? AND timestamp >= ?')
        .get(userId, windowStart);
      const resetMs = (oldest?.ts ?? nowMs) + WINDOW_MS;
      return { ok: false, remaining: 0, resetMs };
    }

    // 3. Consume a token (insert a timestamped entry)
    db.prepare('INSERT INTO rate_limits (user_id, timestamp) VALUES (?, ?)').run(userId, nowMs);

    const remaining = Math.max(RATE - currentCount - 1, 0);
    // Reset time: the oldest token in the window will expire at ts + WINDOW_MS
    const oldest = db
      .prepare('SELECT MIN(timestamp) as ts FROM rate_limits WHERE user_id = ? AND timestamp >= ?')
      .get(userId, windowStart);
    const resetMs = (oldest?.ts ?? nowMs) + WINDOW_MS;
    return { ok: true, remaining, resetMs };
  });

  return txn();
}
