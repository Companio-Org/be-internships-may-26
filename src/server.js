import Fastify from "fastify";
import "dotenv/config";
import { checkRateLimit } from "./rateLimit.js";
import { createSignal, listSignals } from "./signals.js";
import { getDb } from "./db.js";

const PORT = parseInt(process.env.PORT || "8080", 10);
const API_KEY = process.env.API_KEY || "change-me";

const app = Fastify({ logger: true });

// ─── Auth hook ───────────────────────────────────────────────────────────────
app.addHook("onRequest", async (req, reply) => {
  // Skip auth for healthz
  if (req.url === "/healthz") return;

  const key = req.headers["x-api-key"];
  if (!key || key !== API_KEY) {
    return reply.code(401).send({ error: "Unauthorized" });
  }
});

// ─── Health ──────────────────────────────────────────────────────────────────
app.get("/healthz", async () => ({ status: "ok" }));

// ─── POST /v1/signals ────────────────────────────────────────────────────────
app.post("/v1/signals", async (req, reply) => {
  const { userId, type, payload } = req.body ?? {};

  if (!userId || !type || payload === undefined) {
    return reply.code(400).send({
      error: "Missing required fields: userId, type, payload",
    });
  }

  // Rate limit check
  let rl;
  try {
    rl = checkRateLimit(userId);
  } catch (err) {
    req.log.error(err, "Rate limit DB error");
    return reply.code(503).send({ error: "Service temporarily unavailable" });
  }

  if (!rl.allowed) {
    reply.header("X-RateLimit-Limit", rl.limit);
    reply.header("X-RateLimit-Remaining", 0);
    return reply.code(429).send({
      error: "Rate limit exceeded",
      retryAfterSeconds: 60,
    });
  }

  const idempotencyKey = req.headers["idempotency-key"] || null;

  let result;
  try {
    result = await createSignal({ userId, type, payload }, idempotencyKey);
  } catch (err) {
    req.log.error(err, "Failed to create signal after retries");
    return reply.code(503).send({ error: "Service temporarily unavailable" });
  }

  reply.header("X-RateLimit-Limit", rl.limit);
  reply.header("X-RateLimit-Remaining", rl.limit - rl.current);

  const status = result.created ? 201 : 200;
  return reply.code(status).send(result.signal);
});

// ─── GET /v1/signals ─────────────────────────────────────────────────────────
app.get("/v1/signals", async (req, reply) => {
  const { userId, limit } = req.query ?? {};

  if (!userId) {
    return reply.code(400).send({ error: "userId query param is required" });
  }

  try {
    const signals = await listSignals(userId, parseInt(limit || "20", 10));
    return reply.send({ signals, count: signals.length });
  } catch (err) {
    req.log.error(err, "Failed to list signals after retries");
    return reply.code(503).send({ error: "Service temporarily unavailable" });
  }
});

// ─── Start ───────────────────────────────────────────────────────────────────
try {
  // Initialise DB on startup
  getDb();
  await app.listen({ port: PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
