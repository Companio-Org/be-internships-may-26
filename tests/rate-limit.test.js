/**
 * Rate Limit Tests
 * Run with: node --test
 */

import { strict as assert } from "assert";
import { test, before, after } from "node:test";
import { randomUUID } from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import { unlinkSync, existsSync } from "fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_DB = path.join(__dirname, "..", "data", "test_rl.db");

process.env.DATABASE_URL = TEST_DB;
process.env.API_KEY = "test-key";
process.env.PORT = "8098";
process.env.RATE_LIMIT_PER_MIN = "5";
process.env.DB_FAIL_RATE = "0";

import Fastify from "fastify";
const { getDb } = await import("../src/db.js");
const { checkRateLimit } = await import("../src/rateLimit.js");
const { createSignal } = await import("../src/signals.js");

async function buildApp() {
  const app = Fastify({ logger: false });

  app.addHook("onRequest", async (req, reply) => {
    if (req.url === "/healthz") return;
    const key = req.headers["x-api-key"];
    if (!key || key !== process.env.API_KEY) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
  });

  app.get("/healthz", async () => ({ status: "ok" }));

  app.post("/v1/signals", async (req, reply) => {
    const { userId, type, payload } = req.body ?? {};
    if (!userId || !type || payload === undefined) {
      return reply.code(400).send({ error: "Missing fields" });
    }
    const rl = checkRateLimit(userId);
    if (!rl.allowed) {
      reply.header("X-RateLimit-Limit", rl.limit);
      reply.header("X-RateLimit-Remaining", 0);
      return reply.code(429).send({ error: "Rate limit exceeded", retryAfterSeconds: 60 });
    }
    reply.header("X-RateLimit-Limit", rl.limit);
    reply.header("X-RateLimit-Remaining", rl.limit - rl.current);
    const result = await createSignal({ userId, type, payload }, null);
    return reply.code(result.created ? 201 : 200).send(result.signal);
  });

  await app.ready();
  return app;
}

let app;

before(async () => {
  if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
  getDb();
  app = await buildApp();
});

after(async () => {
  await app.close();
  try { unlinkSync(TEST_DB); } catch (_) {}
  try { unlinkSync(TEST_DB + "-wal"); } catch (_) {}
  try { unlinkSync(TEST_DB + "-shm"); } catch (_) {}
});

// ─── Tests ───────────────────────────────────────────────────────────────────

test("Allows exactly RATE_LIMIT_PER_MIN requests then blocks", async () => {
  const userId = "user_" + randomUUID().slice(0, 8);
  const LIMIT = parseInt(process.env.RATE_LIMIT_PER_MIN, 10); // 5

  const responses = [];
  for (let i = 0; i <= LIMIT; i++) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/signals",
      headers: { "x-api-key": "test-key" },
      payload: { userId, type: "rl_test", payload: String(i) },
    });
    responses.push(res.statusCode);
  }

  const allowed = responses.filter((s) => s === 201).length;
  const blocked = responses.filter((s) => s === 429).length;

  assert.equal(allowed, LIMIT, `Should allow exactly ${LIMIT} requests`);
  assert.equal(blocked, 1, "Should block the request over the limit");
});

test("Returns 429 with retryAfterSeconds when rate limited", async () => {
  const userId = "user_" + randomUUID().slice(0, 8);
  const LIMIT = parseInt(process.env.RATE_LIMIT_PER_MIN, 10);

  for (let i = 0; i < LIMIT; i++) {
    await app.inject({
      method: "POST",
      url: "/v1/signals",
      headers: { "x-api-key": "test-key" },
      payload: { userId, type: "exhaust", payload: String(i) },
    });
  }

  const res = await app.inject({
    method: "POST",
    url: "/v1/signals",
    headers: { "x-api-key": "test-key" },
    payload: { userId, type: "exhaust", payload: "over" },
  });

  assert.equal(res.statusCode, 429);
  const body = JSON.parse(res.payload);
  assert.ok(body.retryAfterSeconds, "Should include retryAfterSeconds");
});

test("Rate limit is per userId — different users don't share quota", async () => {
  const LIMIT = parseInt(process.env.RATE_LIMIT_PER_MIN, 10);
  const userA = "user_" + randomUUID().slice(0, 8);
  const userB = "user_" + randomUUID().slice(0, 8);

  // Exhaust userA
  for (let i = 0; i < LIMIT; i++) {
    await app.inject({
      method: "POST",
      url: "/v1/signals",
      headers: { "x-api-key": "test-key" },
      payload: { userId: userA, type: "click", payload: String(i) },
    });
  }

  // userB should still be allowed
  const res = await app.inject({
    method: "POST",
    url: "/v1/signals",
    headers: { "x-api-key": "test-key" },
    payload: { userId: userB, type: "click", payload: "0" },
  });

  assert.equal(res.statusCode, 201, "userB should not be affected by userA's rate limit");
});

test("X-RateLimit headers are present on allowed requests", async () => {
  const userId = "user_" + randomUUID().slice(0, 8);

  const res = await app.inject({
    method: "POST",
    url: "/v1/signals",
    headers: { "x-api-key": "test-key" },
    payload: { userId, type: "click", payload: "x" },
  });

  assert.equal(res.statusCode, 201);
  assert.ok(res.headers["x-ratelimit-limit"], "Should have X-RateLimit-Limit header");
  assert.ok(res.headers["x-ratelimit-remaining"] !== undefined, "Should have X-RateLimit-Remaining header");
});

test("Concurrent burst: rate limit holds under parallel requests", async () => {
  const userId = "user_" + randomUUID().slice(0, 8);
  const LIMIT = parseInt(process.env.RATE_LIMIT_PER_MIN, 10);

  // Send LIMIT+3 requests concurrently
  const results = await Promise.all(
    Array.from({ length: LIMIT + 3 }, () =>
      app.inject({
        method: "POST",
        url: "/v1/signals",
        headers: { "x-api-key": "test-key" },
        payload: { userId, type: "burst", payload: "concurrent" },
      })
    )
  );

  const allowed = results.filter((r) => r.statusCode === 201).length;
  const blocked = results.filter((r) => r.statusCode === 429).length;

  assert.ok(allowed <= LIMIT, `Should never allow more than ${LIMIT} requests, got ${allowed}`);
  assert.ok(blocked >= 3, `Should block at least 3 excess requests, got ${blocked}`);
});
