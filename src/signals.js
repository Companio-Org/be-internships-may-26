import db from './db.js';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function withRetry(fn, retries = 3, baseDelayMs = 50) {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      if (Math.random() < parseFloat(process.env.DB_FAIL_RATE ?? '0')) {
        throw new Error('Simulated DB failure');
      }
      return fn();
    } catch (err) {
      if (attempt === retries - 1) throw err;
      const delay = baseDelayMs * Math.pow(2, attempt) + Math.random() * 20;
      await sleep(delay);
    }
  }
}

export async function createSignal({ userId, type, payload, idempotencyKey }) {
  return withRetry(() => {
    if (idempotencyKey) {
      const existing = db.findByIdempotencyKey(idempotencyKey);
      if (existing) return existing;
    }
    return db.insertSignal({ userId, type, payload, idempotencyKey });
  });
}

export async function getSignals({ userId, limit = 20 }) {
  return withRetry(() => db.getSignalsByUser(userId, parseInt(limit)));
}