# Scale Plan — Signals Service (10k RPS)

## Data Model / Indexes

Current SQLite schema has:
- `UNIQUE(idempotency_key)` — implicit B-tree index, O(log n) idempotency lookups
- `idx_user_created(user_id, created_at)` — covers `WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`
- `idx_rl_user_ts(user_id, timestamp)` — covering index for all 3 rate-limit query patterns
  (DELETE old entries, COUNT active entries, MIN timestamp for reset time)

At 10k RPS, migrate to **PostgreSQL** (RDS/Aurora):
- Same index strategy applies; add `BRIN` index on `created_at` for time-range archival queries
- Partition `signals` by `created_at` (weekly or daily ranges) to bound index size and enable fast purging
- Separate `idempotency_keys(key TEXT PK, signal_id BIGINT, expires_at TIMESTAMPTZ)` table with
  a TTL of 24 h and a background job to purge expired keys — prevents unbounded table growth
- Add `pg_partman` or a scheduled Lambda to automate partition management

## Idempotency Across Instances

**Current (single instance):** SQLite `UNIQUE` constraint is the serialisation point — safe.

**At scale (multi-instance):**
1. **Redis layer (fast path):** On each POST, do `SET idempotency:<key> <signal_id> NX EX 86400`
   before touching the DB. A `NX` (not-exists) set is atomic and O(1).
   - Hit → return cached signal_id (no DB write, ~0.1 ms)
   - Miss → proceed to DB upsert
2. **DB unique constraint (safety net):** Even if two instances race past the Redis check,
   the DB-level UNIQUE constraint guarantees exactly one insert succeeds. The loser reads
   back the winner's row.
3. **Redis unavailable:** Fall through to DB-only path (higher latency, still correct).

This gives idempotency that is: fast (Redis), correct (DB constraint), and fault-tolerant.

## Rate Limiting Across Instances

**Current (single instance):** SQLite transaction-wrapped sliding window — safe, atomic.

**At scale (multi-instance):**
Use **Redis sorted sets** with a Lua script for atomicity:
```
-- Sliding window in Redis (runs atomically on Redis server)
local key   = "rl:" .. userId
local now   = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local window = tonumber(ARGV[3])  -- 60000 ms

redis.call("ZREMRANGEBYSCORE", key, "-inf", now - window)  -- purge old
local count = redis.call("ZCARD", key)
if count >= limit then
  local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")[2]
  return { 0, 0, oldest + window }  -- { ok=false, remaining, resetMs }
end
redis.call("ZADD", key, now, now .. "-" .. math.random())
redis.call("PEXPIRE", key, window)
return { 1, limit - count - 1, now + window }
```
Redis is single-threaded → the Lua script is the serialisation point → no race conditions
across any number of app instances.

**Alternative:** API Gateway-level rate limiting (AWS API Gateway, Kong, Apigee) — moves
the concern entirely out of the application tier.

## Observability (Logs / Metrics / Alerts)

**Structured logging** (already via Fastify's pino):
- `idempotent_replay` — key, existing signal id
- `rate_limited` — userId, remaining, resetMs
- `db_retry_attempt` — attempt #, delay ms, error code
- `db_retry_exhausted` — total attempts, error code
- `db_unavailable` — ctx (which DB call), error detail

**Metrics** (Prometheus / CloudWatch):
| Metric | Type | Alert threshold |
|---|---|---|
| `http_requests_total{status}` | Counter | error rate > 1% |
| `http_request_duration_seconds` | Histogram | p99 > 100 ms |
| `rate_limit_rejections_total` | Counter | rejection rate > 20% |
| `idempotent_hits_total` | Counter | — (informational) |
| `db_retry_attempts_total` | Counter | retry rate > 5% |
| `db_unavailable_total` | Counter | any spike → page |

**Distributed tracing:** OpenTelemetry → Jaeger/Tempo. Trace spans for DB calls and
retry loops to pinpoint latency sources.

**Dashboards:** Grafana — request rate, error rate, p50/p99 latency, rate-limit ratio,
DB retry rate, idempotent hit ratio.

## Failure Modes (DB Down / Partial Outages / Retries)

| Scenario | Behaviour | Recovery |
|---|---|---|
| Transient `SQLITE_BUSY` / `SQLITE_LOCKED` | Retry with exponential backoff + jitter (3 attempts, 50–400 ms) | Auto-recovers |
| DB completely down (all retries fail) | Return `503` with `Retry-After: 1` | Client retries; circuit breaker opens after N consecutive failures |
| Partial DB outage (reads ok, writes fail) | GET still serves; POST returns 503 | Circuit breaker trips writes only |
| Duplicate write on retry | Safe — `upsertSignal` uses UNIQUE constraint; retrying returns same row | No duplicates ever |
| Redis down (at scale) | Fall back to DB-only idempotency + rate limiting | Higher latency, correct |
| App instance crash mid-request | In-flight request fails; client retries with same `Idempotency-Key` → gets existing row | Idempotency guarantees safety |

**Circuit breaker pattern** (for production): After N consecutive DB errors within a
time window, open the circuit and reject all DB-bound requests with 503 for a cooldown
period, then probe with a single request before closing. Libraries: `cockatiel`, `opossum`.

## 10k RPS Design Sketch (Infra & Cost Ballpark)

```
                    ┌─────────────────┐
 Clients ──────────▶│  Load Balancer  │  ALB — $20/mo
                    └────────┬────────┘
              ┌──────────────┼──────────────┐
              ▼              ▼              ▼
       ┌──────────┐  ┌──────────┐  ┌──────────┐
       │ App × 4  │  │ App × 4  │  │ App × 4  │  ECS Fargate c6g.large
       │ Fastify  │  │ Fastify  │  │ Fastify  │  ~2.5k RPS each
       └────┬─────┘  └────┬─────┘  └────┬─────┘  $30/mo each → $120/mo
            │             │             │
            ▼             ▼             ▼
      ┌──────────────────────────────────┐
      │   Redis (ElastiCache r6g.large)  │  Rate limiting + idempotency cache
      │   ~100k ops/sec                  │  $150/mo
      └─────────────────┬────────────────┘
                        │ cache miss only
                        ▼
      ┌──────────────────────────────────┐
      │  PostgreSQL (RDS r6g.large)      │  Primary + 1 read replica
      │  + PgBouncer connection pooler   │  $300/mo
      └──────────────────────────────────┘
```

**Total: ~$590/mo for 10k RPS sustained.**

Key design principles:
- **Stateless app tier** — no in-memory state → trivial horizontal auto-scaling
- **Redis as hot layer** — absorbs ~90% of idempotency lookups and all rate-limit checks
- **DB as cold layer** — only new signals reach it; connection pool (PgBouncer) prevents
  connection exhaustion at high concurrency
- **Auto-scaling** — ECS/Kubernetes scales app instances on CPU > 60% or request queue depth
- **Read replicas** — GET /v1/signals routes to replica, freeing primary for writes only
