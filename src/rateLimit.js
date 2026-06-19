const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;
const buckets = new Map();
const locks = new Map();

export function checkAndConsume(userId, nowMs = Date.now()) {
  if (!locks.has(userId)) {
    locks.set(userId, Promise.resolve());
  }
  
  const wStart = nowMs - WINDOW_MS;
  let ent = buckets.get(userId);
  
  if (!ent || ent.ts < wStart) {
    ent = { ts: nowMs, cnt: 0, requests: [] };
    buckets.set(userId, ent);
  }
  
  ent.requests = ent.requests.filter(t => t >= wStart);
  ent.requests.push(nowMs);
  ent.cnt = ent.requests.length;
  
  const ok = ent.cnt <= RATE;
  const resetMs = ent.ts + WINDOW_MS;
  const remaining = Math.max(RATE - ent.cnt, 0);
  
  return { ok, remaining, resetMs };
}
