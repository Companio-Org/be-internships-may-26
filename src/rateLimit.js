const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;
const buckets = new Map();
export function checkAndConsume(userId, nowMs = Date.now()) {
  const wStart = nowMs - WINDOW_MS;
  let timestamps = buckets.get(userId) || [];
  timestamps = timestamps.filter(ts => ts > wStart);
  let ok = false;
  if(timestamps.length < RATE) {
    ok = true;
    timestamps.push(nowMs);
  }

  buckets.set(userId, timestamps);
  const remaining = Math.max(RATE - timestamps.length, 0);
  const oldestTs = timestamps.length > 0 ? timestamps[0] : nowMs;
  const resetMs = oldestTs + WINDOW_MS; 
  return { ok, remaining, resetMs };
}