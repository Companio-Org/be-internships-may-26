import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.join(__dirname, '../data/signals.db.json');

mkdirSync(path.join(__dirname, '../data'), { recursive: true });

let store = { signals: [], rateLimits: [], nextId: 1 };
if (existsSync(dbPath)) {
  try { store = JSON.parse(readFileSync(dbPath, 'utf8')); } catch {}
}

function save() {
  writeFileSync(dbPath, JSON.stringify(store), 'utf8');
}

const db = {
  findByIdempotencyKey(key) {
    return store.signals.find(s => s.idempotencyKey === key) ?? null;
  },
  insertSignal({ userId, type, payload, idempotencyKey }) {
    const signal = {
      id: store.nextId++,
      userId, type, payload,
      idempotencyKey: idempotencyKey ?? null,
      createdAt: Date.now()
    };
    store.signals.push(signal);
    save();
    return signal;
  },
  getSignalsByUser(userId, limit) {
    return store.signals
      .filter(s => s.userId === userId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  },
  getRateLimitCount(userId, windowStart) {
    return store.rateLimits.filter(
      r => r.userId === userId && r.timestamp >= windowStart
    ).length;
  },
  addRateLimitEntry(userId) {
    store.rateLimits.push({ userId, timestamp: Date.now() });
    const cutoff = Date.now() - 60000;
    store.rateLimits = store.rateLimits.filter(r => r.timestamp >= cutoff);
    save();
  }
};

export default db;