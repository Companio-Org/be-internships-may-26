const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;
const buckets = new Map();

export function checkAndConsume(userId, nowMs = Date.now()) {
  let reqs = buckets.get(userId) || [];
  
  const wStart = nowMs - WINDOW_MS;
  reqs = reqs.filter(ts => ts > wStart);
  
  let ok = false;
  let remaining = 0;
  
  if (reqs.length < RATE) {
    ok = true;
    reqs.push(nowMs);
    remaining = RATE - reqs.length;
  }
  
  buckets.set(userId, reqs);
  
  const resetMs = reqs.length > 0 ? reqs[0] + WINDOW_MS : nowMs + WINDOW_MS;
  
  return { ok, remaining, resetMs };
}
