const RATE = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60_000;
const buckets = new Map();

export function checkAndConsume(userId, nowMs = Date.now()) {
  const windowTs = Math.floor(nowMs / WINDOW_MS) * WINDOW_MS;
  const ent = buckets.get(userId);

  if (!ent || ent.windowTs !== windowTs) {
    buckets.set(userId, { windowTs, cnt: 1 });
    return {
      ok: true,
      remaining: RATE - 1,
      resetMs: windowTs + WINDOW_MS,
    };
  }

  ent.cnt += 1;

  const ok = ent.cnt <= RATE;
  const remaining = Math.max(RATE - ent.cnt, 0);

  return {
    ok,
    remaining,
    resetMs: windowTs + WINDOW_MS,
  };
}