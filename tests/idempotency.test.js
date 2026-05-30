/**
 * Idempotency Tests
 * Run with: node --test
 */

import { strict as assert } from "assert";
import { test, before, after } from "node:test";
import { randomUUID } from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import { unlinkSync, existsSync } from "fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_DB = path.join(__dirname, "..", "data", "test_idem.db");

process.env.DATABASE_URL = TEST_DB;
process.env.API_KEY = "test-key";
process.env.PORT = "8097";
process.env.RATE_LIMIT_PER_MIN = "100"; // high limit so rate limit doesn't interfere
process.env.DB_FAIL_RATE = "0";

import Fastify from "fastify";
const { getDb } = await import("../src/db.js");
const { checkRateLimit } = await import("../src/rateLimit.js");
const { createSignal, listSignals } = await import("../src/signals.js");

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
    if (!rl.allowed) return reply.code(429).send({ error: "Rate limit exceeded" });
    const idempotencyKey = req.headers["idempotency-key"] || null;
    const result = await createSignal({ userId, type, payload }, idempotencyKey);
    return reply.code(result.created ? 201 : 200).send(result.signal);
  });

  app.get("/v1/signals", async (req, reply) => {
    const { userId, limit } = req.query ?? {};
    if (!userId) return reply.code(400).send({ error: "userId required" });
    const signals = await listSignals(userId, parseInt(limit || "20", 10));
    return reply.send({ signals, count: signals.length });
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

test("Same idempotency key returns same signal (201 then 200)", async () => {
  const userId = "user_" + randomUUID().slice(0, 8);
  const key = randomUUID();

  const r1 = await app.inject({
    method: "POST",
    url: "/v1/signals",
    headers: { "x-api-key": "test-key", "idempotency-key": key },
    payload: { userId, type: "pageview", payload: "/home" },
  });
  const r2 = await app.inject({
    method: "POST",
    url: "/v1/signals",
    headers: { "x-api-key": "test-key", "idempotency-key": key },
    payload: { userId, type: "pageview", payload: "/home" },
  });

  assert.equal(r1.statusCode, 201);
  assert.equal(r2.statusCode, 200);
  assert.equal(JSON.parse(r1.payload).id, JSON.parse(r2.payload).id);
});

test("Concurrent requests with same idempotency key produce exactly one record", async () => {
  const userId = "user_" + randomUUID().slice(0, 8);
  const key = randomUUID();

  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      app.inject({
        method: "POST",
        url: "/v1/signals",
        headers: { "x-api-key": "test-key", "idempotency-key": key },
        payload: { userId, type: "burst", payload: "concurrent" },
      })
    )
  );

  const ids = results.map((r) => JSON.parse(r.payload).id);
  assert.equal(new Set(ids).size, 1, "All concurrent requests must return the same signal id");
});

test("Different idempotency keys create distinct signals", async () => {
  const userId = "user_" + randomUUID().slice(0, 8);

  const r1 = await app.inject({
    method: "POST",
    url: "/v1/signals",
    headers: { "x-api-key": "test-key", "idempotency-key": randomUUID() },
    payload: { userId, type: "click", payload: "btn" },
  });
  const r2 = await app.inject({
    method: "POST",
    url: "/v1/signals",
    headers: { "x-api-key": "test-key", "idempotency-key": randomUUID() },
    payload: { userId, type: "click", payload: "btn" },
  });

  assert.notEqual(JSON.parse(r1.payload).id, JSON.parse(r2.payload).id);
});

test("No idempotency key always creates a new signal", async () => {
  const userId = "user_" + randomUUID().slice(0, 8);

  const r1 = await app.inject({
    method: "POST",
    url: "/v1/signals",
    headers: { "x-api-key": "test-key" },
    payload: { userId, type: "click", payload: "btn" },
  });
  const r2 = await app.inject({
    method: "POST",
    url: "/v1/signals",
    headers: { "x-api-key": "test-key" },
    payload: { userId, type: "click", payload: "btn" },
  });

  assert.equal(r1.statusCode, 201);
  assert.equal(r2.statusCode, 201);
  assert.notEqual(JSON.parse(r1.payload).id, JSON.parse(r2.payload).id);
});

test("Idempotent signal is retrievable via GET", async () => {
  const userId = "user_" + randomUUID().slice(0, 8);
  const key = randomUUID();

  await app.inject({
    method: "POST",
    url: "/v1/signals",
    headers: { "x-api-key": "test-key", "idempotency-key": key },
    payload: { userId, type: "login", payload: "session_abc" },
  });
  // Replay
  await app.inject({
    method: "POST",
    url: "/v1/signals",
    headers: { "x-api-key": "test-key", "idempotency-key": key },
    payload: { userId, type: "login", payload: "session_abc" },
  });

  const list = await app.inject({
    method: "GET",
    url: `/v1/signals?userId=${userId}`,
    headers: { "x-api-key": "test-key" },
  });

  const body = JSON.parse(list.payload);
  assert.equal(body.count, 1, "Replayed idempotent request must not create a duplicate");
});
