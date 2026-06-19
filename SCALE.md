# SCALE.md — Production Scaling Plan (10k RPS)

## Current Architecture

```
Client → Fastify (single process) → better-sqlite3 (WAL mode) → signals.db
```

Single-process, single-file SQLite. Works for development and low-traffic scenarios.
Target: **10,000 requests per second** with horizontal scaling.

---

## Database

### Current
- **better-sqlite3** with WAL journal mode
- Single writer, concurrent readers
- `idempotency_key UNIQUE` index enforces atomic deduplication at DB level
- `idx_user_created (user_id, created_at)` supports list queries efficiently

### Production Migration Path: PostgreSQL / PlanetScale

#### Indexes
```sql
-- Already present equivalents:
CREATE UNIQUE INDEX idx_idempotency_key ON signals(idempotency_key);
CREATE INDEX idx_user_created ON signals(user_id, created_at DESC);

-- Additional for analytics / admin queries:
CREATE INDEX idx_type ON signals(type);
CREATE INDEX idx_created_at ON signals(created_at DESC);
```

#### Connection Pooling
- Use **PgBouncer** in transaction-mode pooling in front of PostgreSQL
- Pool size: `(num_cores * 2) + effective_spindle_count` per instance
- Keep `max_client_conn` well above peak concurrency per node

#### Read Replicas
- Route `GET /v1/signals` queries to read replicas
- Route `POST /v1/signals` (writes) to primary only
- Use a connection routing layer (e.g. RDS Proxy, PgBouncer with read/write split)

#### Partitioning
- Partition `signals` table by `created_at` (range partitioning, monthly)
- Keeps hot partitions small, allows cheap archival of old data
- Example: `PARTITION BY RANGE (created_at)` in PostgreSQL

#### Idempotency Table (dedicated at scale)
```sql
CREATE TABLE idempotency_keys (
  key         TEXT PRIMARY KEY,
  signal_id   BIGINT NOT NULL REFERENCES signals(id),
  created_at  BIGINT NOT NULL
);
```
- Separate table allows TTL-based cleanup without touching signals table
- Index on `created_at` for cleanup jobs

---

## Rate Limiting

### Current Implementation
- Sliding-window log per `userId` stored in an in-process `Map`
- Evicts timestamps outside the 60-second window on every request
- Node.js is single-threaded so no internal race conditions
- **Limitation**: per-process only — two instances share no state

### Production Version: Redis Sliding Window

```
ZADD  rl:{userId}  {nowMs}  {nowMs}          -- add current timestamp
ZREMRANGEBYSCORE rl:{userId} 0 {nowMs-60000} -- evict old entries
ZCARD rl:{userId}                             -- count requests in window
EXPIRE rl:{userId} 60                         -- auto-cleanup
```

All four commands wrapped in a **Lua script** executed atomically with `EVAL` — no race between count-check and add.

```lua
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
if count < limit then
  redis.call('ZADD', key, now, now)
  redis.call('EXPIRE', key, math.ceil(window / 1000))
  return 1  -- allowed
end
return 0  -- denied
```

#### Token Bucket Alternative
- Use Redis `INCR` + TTL for simpler fixed-window (allows burst at boundary)
- Use Redis sorted sets (above) for sliding window (no boundary burst)
- For true token bucket: store `{tokens, lastRefill}` in a Redis hash, update atomically via Lua

---

## Idempotency at Scale

### Current
- SQLite `UNIQUE` constraint on `idempotency_key`
- `INSERT OR IGNORE` + `SELECT` in a single `db.transaction()` — atomic in SQLite

### Production
- Same `INSERT ON CONFLICT DO NOTHING` pattern works in PostgreSQL
- Add **Redis cache layer** for hot idempotency keys:
  1. Check Redis first (sub-millisecond)
  2. On miss, check DB
  3. On DB insert, populate Redis with TTL (e.g. 24h)
- This reduces DB load for retry-heavy clients

---

## Horizontal Scaling Architecture

```
                        ┌─────────────┐
         Clients ──────▶│ Load Balancer│ (e.g. ALB, Nginx)
                        └──────┬──────┘
                               │
              ┌────────────────┼────────────────┐
              ▼                ▼                ▼
       ┌────────────┐  ┌────────────┐  ┌────────────┐
       │  Fastify 1 │  │  Fastify 2 │  │  Fastify N │
       └─────┬──────┘  └─────┬──────┘  └─────┬──────┘
             │               │               │
             └───────────────┼───────────────┘
                             │
                    ┌────────┴────────┐
                    │  Redis Cluster  │  ← rate limits + idem cache
                    └────────┬────────┘
                             │
                    ┌────────┴────────┐
                    │   PostgreSQL    │  ← primary (writes)
                    │  + Read Replica │  ← replica (reads)
                    └─────────────────┘
```

---

## High Throughput: 10k RPS Strategy

### Immediate wins (no architecture change)
- WAL mode (already enabled): allows concurrent readers with single writer
- Connection pool: PgBouncer reduces connection overhead dramatically
- Sliding-window rate limiter in Redis: O(log N) per request

### Async write pipeline for extreme throughput
```
POST /v1/signals
       │
       ▼
  Validate + Idem check (Redis, ~1ms)
       │
       ▼
  Publish to Kafka/SQS topic "signals.ingest"  (~2ms)
       │
       ▼
  Return 202 Accepted + { requestId }
       
  [Async Worker]
  Consume from Kafka → batch INSERT into PostgreSQL (1000 rows/batch)
```

- **Throughput**: Kafka handles millions of messages/sec; DB sees batched inserts
- **Trade-off**: writes become eventually consistent (acceptable for signal ingestion)
- **Idempotency**: Kafka message key = `idempotency_key`; DB upsert on consume

### Caching
- Cache `GET /v1/signals?userId=X` responses in Redis with short TTL (1–5s)
- Cache-aside pattern: invalidate on new signal insert for that userId
- CDN (CloudFront/Fastly) for `/healthz`

### Observability
- Instrument with **OpenTelemetry**: traces per request, DB query latency, rate-limit hits
- Metrics: `signals_created_total`, `rate_limit_rejected_total`, `db_retry_total`
- Alerts: p99 latency > 200ms, error rate > 1%, rate-limit rejection spike

### Batching
- Group inserts: accumulate signals in memory for 5ms, batch-insert up to 500 rows
- Reduces DB round-trips by 500× at peak load

---

## Summary Table

| Concern | Single Instance | 10k RPS Production |
|---|---|---|
| Rate limiting | In-memory Map | Redis Lua sliding window |
| Idempotency store | SQLite UNIQUE | PostgreSQL UNIQUE + Redis cache |
| DB connections | Single connection | PgBouncer pool + read replicas |
| Write throughput | ~2k writes/s | Kafka → async batch workers |
| Partitioning | None | Monthly range partitions |
| Observability | Fastify logger | OpenTelemetry + Prometheus |
