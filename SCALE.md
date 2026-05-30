# Scale Plan — Signals Service at 10k RPS

## Data Model / Indexes

The `signals` table has three indexes:

- **PRIMARY KEY (id)** — UUID, used for single-row lookups on idempotency re-fetches.
- **UNIQUE (idempotency_key)** — enforces at the DB level; the engine resolves races atomically.
- **INDEX (user_id)** — powers the `GET /v1/signals?userId=` query.
- **INDEX (created_at)** — allows efficient range scans for TTL cleanup of old signals.

At 10k RPS sustained, SQLite becomes the bottleneck (single writer). Migration path → **PostgreSQL** with connection pooling (`pgBouncer`, pool size ~50–100 per node).

## Idempotency Across Instances

Current (single-instance): `INSERT OR IGNORE` + re-`SELECT` is race-free within one process because SQLite serialises writes.

At scale (N instances):

1. Move idempotency storage to **Redis** with `SET NX PX <TTL>` (atomic, single-writer, cluster-safe).  
   - Key: `idem:<idempotency_key>` → signal JSON.
   - TTL: 24 hours (matches typical client retry windows).
2. On cache miss, proceed to Postgres `INSERT … ON CONFLICT (idempotency_key) DO NOTHING` + re-`SELECT`. The DB unique constraint is the final arbiter.
3. Two-phase guarantee: Redis is the fast path; Postgres is the source of truth.

## Rate Limiting Across Instances

Current (single-instance): atomic SQLite upsert inside a transaction.

At scale:

1. **Redis Lua script** (sliding window or fixed window):  
   ```lua
   local key = "rl:" .. userId .. ":" .. window
   local count = redis.call("INCR", key)
   if count == 1 then redis.call("EXPIRE", key, 60) end
   return count
   ```
   Lua scripts execute atomically on a single Redis node — no race conditions across any number of app instances.
2. Window = 1-minute fixed bucket (same semantics as current implementation).
3. Redis Cluster: shard by `userId` hash tag `{userId}` so all a user's keys land on the same node — keeps Lua atomic.

## Observability (Logs / Metrics / Alerts)

- **Structured JSON logs** (Fastify's built-in pino): request id, userId (hashed for PII), latency, status code, retry count.
- **Prometheus metrics** via `fastify-metrics`:
  - `signals_created_total` (counter, labels: type)
  - `rate_limit_rejected_total` (counter, labels: userId_hash)
  - `db_retry_total` (counter, labels: attempt)
  - `http_request_duration_ms` (histogram, labels: route, status)
- **Alerts** (Alertmanager / PagerDuty):
  - p99 latency > 200 ms → warn
  - `db_retry_total` rate > 10/s → page (DB instability)
  - Error rate > 1% → page

## Failure Modes

| Failure | Behaviour | Recovery |
|---|---|---|
| DB transient error | Retry with exponential backoff + jitter (4 retries, base 50 ms, cap 2 s) | Auto-heals on DB recovery |
| DB down completely | All retries exhausted → 503 returned | Health check excludes instance from LB until DB recovers |
| Redis down (rate limiter) | Fail-open (allow request) with warning log — avoids cascading rejection storm | Alert fires; Redis auto-restart |
| Redis down (idempotency) | Fall through to Postgres path | Higher DB load; monitor |
| Duplicate on retry | INSERT … ON CONFLICT is idempotent; re-SELECT returns same row | No duplicate created |
| App crash mid-write | SQLite WAL / Postgres WAL ensures atomicity | No partial writes |

## 10k RPS Design Sketch

### Traffic shape
- 10 000 req/s → ~600 000 req/min
- Assume 70% POST, 30% GET

### Infra

```
                        ┌────────────────────────┐
Internet ──► NLB/ALB ──► App instances (k8s pods) ├──► Redis Cluster (rate limit + idem)
                        └─────────┬──────────────┘
                                  │
                            pgBouncer pool
                                  │
                         Postgres primary + 2 replicas
                            (reads → replicas)
```

- **App pods**: 8–16 pods × 4 vCPU each. Node.js is single-threaded but Fastify handles ~5–8k RPS per core; 16 cores → ~80k RPS headroom.
- **Redis**: 3-node cluster (write leader + 2 replicas). Handles >1M ops/s; rate-limit incr is O(1).
- **Postgres**: `r6g.2xlarge` primary, 2 read replicas. pgBouncer pool size 100. Expect ~7k writes/s — within Postgres's 10–20k TPS on NVMe.
- **Connection pooling**: pgBouncer in transaction mode, pool_size=100 per app node.

### Horizontal scale
- Stateless app pods — scale via HPA on CPU/RPS.
- Redis handles fan-out automatically.
- Postgres scales reads via replicas; writes scale via partitioning by `user_id` range if needed beyond ~20k TPS.

### Cost ballpark (AWS us-east-1, ~2026 pricing)
| Component | Size | $/month |
|---|---|---|
| EKS nodes (8 × c6g.2xlarge) | 8 vCPU × 8 nodes | ~$700 |
| Redis cluster (3 × cache.r6g.large) | — | ~$400 |
| RDS Postgres (r6g.2xlarge + 2 replicas) | — | ~$900 |
| NLB | 10k RPS | ~$200 |
| **Total** | | **~$2 200/month** |

### Indexes at scale
- Add `created_at` to `signals` as a range-partition key in Postgres.
- Partial index: `CREATE INDEX CONCURRENTLY ON signals (user_id, created_at DESC) WHERE idempotency_key IS NULL` for non-idempotent list queries.
- Archive signals older than 90 days to S3 via pg_partman or a nightly job.
