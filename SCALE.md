# Scaling to 10k RPS

## Current prototype
SQLite (better-sqlite3, WAL mode) is used for both signal storage and rate-limit counters. The atomic increment-and-check pattern (`INSERT ... ON CONFLICT ... RETURNING`) makes idempotency and rate limiting race-free and multi-instance safe today (verified with concurrent processes sharing one DB file), but a single SQLite file is not the right engine for sustained 10k RPS — it has a single writer at a time.

## Target architecture

**1. Stateless app tier, horizontally scaled**
N Fastify instances behind a load balancer, no in-process state. Any instance can be added/removed/restarted freely because all shared state lives externally.

**2. Primary datastore: Postgres**
Same `signals` table, same `UNIQUE(idempotency_key)` constraint, same atomic `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING *` pattern — just swap SQLite for Postgres so writes scale across real concurrent connections via MVCC instead of single-writer locking.
- Index: composite `(user_id, created_at DESC)` for the listing query (already in place).
- Connection pooling via PgBouncer (transaction mode) so thousands of short-lived app requests don't each hold a DB connection.

**3. Rate limiting: Redis**
Move rate limiting off the primary datastore so it doesn't compete with signal writes. Use Redis with an atomic `INCR` + `EXPIRE` (via Lua/MULTI to keep it one atomic op) per `userId` per window, or a sliding-window sorted set (`ZADD`/`ZREMRANGEBYSCORE`). Redis executes commands single-threaded, so the increment-and-check stays atomic across every app instance — same principle as the SQLite upsert today, just on infra built for 10k+ ops/sec.

**4. Idempotency store**
Postgres unique constraint stays the source of truth; cache idempotency-key → response in Redis with a short TTL (e.g. 24h) so duplicate retries are served from cache instead of hitting Postgres.

**5. Write path resilience**
Keep retry/backoff-with-jitter for transient errors (connection drops, pool exhaustion), capped at a few attempts, plus a circuit breaker so a struggling DB isn't hammered by every instance retrying at once. For real burst absorption: API does validation + rate-limit check (Redis) + idempotency check (Redis), publishes to a queue (Kafka/SQS), returns immediately; a consumer pool does the actual Postgres insert — decouples ingest throughput from DB write throughput.

**6. Read path**
Cache each user's recent signals page in Redis with a short TTL. Add Postgres read replicas if listing traffic grows independent of write traffic.

**7. Observability & backpressure**
Track p99 latency, pool saturation, queue depth; shed load deliberately (429/503) before the DB falls over.

## Summary
indexes → `(user_id, created_at)` + `unique(idempotency_key)` · pooling → PgBouncer · caching → Redis for rate limits + idempotency + hot reads · queues → Kafka/SQS to decouple ingest from DB writes · horizontal scale → stateless app tier behind LB · idempotency store → Postgres unique constraint (source of truth) + Redis (fast cache).