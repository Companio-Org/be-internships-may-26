import { v4 as uuidv4 } from 'uuid';
import { db, executeWithFailure } from './db.js';

export async function createSignal(userId, type, payload, idempotencyKey) {
  if (!idempotencyKey) {
    const id = uuidv4();
    const createdAt = Date.now();
    const delays = [50, 100, 200];

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        executeWithFailure(() => {
          db.prepare('INSERT INTO signals (id, userId, type, payload, createdAt) VALUES (?, ?, ?, ?, ?)')
            .run(id, userId, type, JSON.stringify(payload), createdAt);
        });

        return { id, userId, type, payload, createdAt };
      } catch (err) {
        if (err.message !== 'db_failure') throw err;
        if (attempt < 2) {
          const jitter = 0.8 + Math.random() * 0.4;
          await new Promise(r => setTimeout(r, delays[attempt] * jitter));
        }
      }
    }

    throw new Error('service_unavailable');
  }

  const existing = db.prepare('SELECT response FROM idempotency_keys WHERE key = ?').get(idempotencyKey);
  if (existing) return JSON.parse(existing.response);

  const id = uuidv4();
  const createdAt = Date.now();
  const delays = [50, 100, 200];

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      executeWithFailure(() => {
        db.prepare('INSERT INTO signals (id, userId, type, payload, createdAt) VALUES (?, ?, ?, ?, ?)')
          .run(id, userId, type, JSON.stringify(payload), createdAt);
      });

      const result = { id, userId, type, payload, createdAt };

      db.prepare('INSERT OR IGNORE INTO idempotency_keys (key, signal_id, response, created_at) VALUES (?, ?, ?, ?)')
        .run(idempotencyKey, id, JSON.stringify(result), createdAt);

      return result;
    } catch (err) {
      if (err.message !== 'db_failure') throw err;
      if (attempt < 2) {
        const jitter = 0.8 + Math.random() * 0.4;
        await new Promise(r => setTimeout(r, delays[attempt] * jitter));
      }
    }
  }

  throw new Error('service_unavailable');
}

export async function getSignals(userId, limit = 20) {
  const cap = Math.min(limit, 100);
  const rows = db.prepare('SELECT * FROM signals WHERE userId = ? ORDER BY createdAt DESC LIMIT ?').all(userId, cap);
  return rows.map(row => ({ ...row, payload: JSON.parse(row.payload) }));
}
