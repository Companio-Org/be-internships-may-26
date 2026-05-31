# Scale Plan — 10k RPS

## Data Model & Indexes

- `signals` table has a `UNIQUE` constraint on `idempotency_key` — enforces deduplication at DB level, no application-level races.
- Index on `(user_id, created_at DESC)` covers the `GET /v1/signals?userId=` query efficiently.
- For 10k RPS, move from SQLite to **PostgreSQL** with a connection pool (PgBouncer or `pg` pool, 10–50 connections per node).

## Idempotency Across Instances

- The UNIQUE constraint on `idempotency_key` makes insert atomic — only one row wins on concurrent upsert attempts across any number of nodes.
- Losing node catches `UNIQUE_VIOLATION`, fetches the winning row, and returns it — no duplicate, no error surface to the client.
- Idempotency keys should expire (e.g. 24 h). Add a `expires_at` column and a scheduled cleanup job or a TTL-based Redis store as the idempotency cache in front of the DB.

## Rate Limiting Across Instances

- Current in-memory `Map` works correctly for **one** Node.js process (synchronous, no races).
- For multi-instance: replace with **Redis + Lua script** (atomic increment + TTL per `userId:window` key). One Redis call per request, ~0.2 ms at p99.
- Alternative: token-bucket via `redis-cell` (Lua-based, single RTT, no drift).
- Sliding window: keep a sorted set in Redis keyed by timestamp; trim entries older than 60 s, `ZCARD` gives the current count.

## Observability

- Structured JSON logs (`req.log.error`) — ship to Datadog / Loki.
- Expose a `/metrics` endpoint (Prometheus counters: `signals_created_total`, `rate_limit_hits_total`, `db_errors_total`).
- Alert on: p99 latency > 200 ms, error rate > 1%, DB connection pool exhaustion.

## Failure Modes

- **DB unavailable**: `withRetry` retries up to 3× with exponential backoff + jitter (50 ms, 150 ms, 400 ms). Returns `503` after all attempts fail — client retries are safe because idempotency key prevents duplicates.
- **Partial outage / split brain**: rate limiter falls back to per-node in-memory if Redis is unavailable (over-counting allowed vs. full unavailability tradeoff — configure per SLA).
- **Circuit breaker** (optional next step): open after 5 consecutive DB failures, half-open after 5 s, to prevent thundering-herd on recovery.

## 10k RPS Design Sketch

```
Client → Load Balancer (AWS ALB)
            ↓
     N × Node.js (Fastify) pods  ← horizontal scale, stateless
            ↓               ↓
        Redis cluster     PostgreSQL primary + read replicas
        (rate limit +     (connection pool: PgBouncer)
         idem cache)
```

| Component | Sizing | Notes |
|-----------|--------|-------|
| Node pods | 8–12 × 2 vCPU | ~1k–1.2k RPS each at <20 ms p99 |
| Redis | 1 primary + 1 replica, `r6g.large` | rate-limit key TTL 60 s |
| PostgreSQL | `db.r6g.xlarge`, 4 vCPU, PgBouncer | bulk of writes; read replicas for GET |
| ALB | managed | sticky off (stateless nodes) |

**Cost ballpark (AWS us-east-1):** ~$600–900 / month for 10k sustained RPS (2 × EC2 c6g.2xlarge + Redis r6g.large + RDS r6g.xlarge).
