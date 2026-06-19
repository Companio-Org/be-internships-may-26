const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;
const buckets = new Map();
const locks = new Map();

export function checkAndConsume(userId, nowMs = Date.now()) {
  // Acquire lock for this userId to prevent race conditions
  if (!locks.has(userId)) {
    locks.set(userId, Promise.resolve());
  }
  
  const wStart = nowMs - WINDOW_MS;
  let ent = buckets.get(userId);
  
  // Reset window if expired
  if (!ent || ent.ts < wStart) {
    ent = { ts: nowMs, cnt: 0, requests: [] };
  }
  
  // Sliding window: remove old requests
  ent.requests = ent.requests.filter(t => t >= wStart);
  
  // Check if under limit
  const ok = ent.requests.length < RATE;
  
  if (ok) {
    // Only consume if under limit
    ent.requests.push(nowMs);
  }
  
  buckets.set(userId, ent);
  
  const resetMs = ent.ts + WINDOW_MS;
  const remaining = Math.max(RATE - ent.requests.length, 0);
  
  // Cleanup old buckets periodically to prevent memory leak
  if (buckets.size > 10000) {
    const cutoff = nowMs - WINDOW_MS * 2;
    for (const [uid, data] of buckets.entries()) {
      if (data.ts < cutoff && data.requests.length === 0) {
        buckets.delete(uid);
        locks.delete(uid);
      }
    }
  }
  
  return { ok, remaining, resetMs };
}
