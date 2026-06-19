# Scale Plan — Signals Service at 10k RPS

## Data Model & Indexes

- **Current schema** — SQLite table `signals` with columns: `id` (PK, autoincrement), `user_id`, `type`, `payload`, `idempotency_key` (UNIQUE), `created_at`.
- **Indexes:**
  - `idx_user_created` on `(user_id, created_at)` — powers the `GET /v1/signals?userId=…` query efficiently via a covering index scan.
  - The UNIQUE constraint on `idempotency_key` creates an implicit B-tree index that enforces atomicity for idempotent inserts.
- **At scale:** Migrate from SQLite to **PostgreSQL** (or CockroachDB for geo-distribution). Add a composite index on `(user_id, created_at DESC)` and a hash index on `idempotency_key` for O(1) lookups. Partition the `signals` table by `created_at` (monthly) to keep index sizes small and enable efficient purging of old data.

## Idempotency Across Instances

- **Current:** SQLite's UNIQUE constraint on `idempotency_key` prevents duplicates within a single process.
- **At scale (multi-instance):**
  1. Move idempotency to a **shared data store** — PostgreSQL `INSERT … ON CONFLICT DO NOTHING` or a dedicated **Redis** key with TTL (e.g., `IDEM:<key>` → `signal_id`, TTL 24h).
  2. Use `INSERT … ON CONFLICT (idempotency_key) DO NOTHING RETURNING *` in PostgreSQL for true atomic upserts — one round-trip, no races.
  3. For extreme throughput, use Redis as a fast first-pass check (`SET NX` with TTL) and PostgreSQL as the durable store — cache-aside pattern.
  4. Set an idempotency key expiry (e.g., 24–48h) to prevent unbounded storage growth.

## Rate Limiting Across Instances

- **Current:** In-memory sliding-window-log per process — fast but not shared.
- **At scale (multi-instance):**
  1. Use **Redis** with a Lua-scripted sliding window or token bucket:
     ```
     MULTI
       ZREMRANGEBYSCORE ratelimit:<userId> 0 <windowStart>
       ZADD ratelimit:<userId> <now> <requestId>
       ZCARD ratelimit:<userId>
       EXPIRE ratelimit:<userId> 60
     EXEC
     ```
  2. This gives O(1) atomic rate limiting shared across all instances.
  3. Alternative: Use a managed rate limiter (e.g., AWS API Gateway throttling, Envoy rate limit service).
  4. Fall back to local in-memory limits if Redis is unavailable (graceful degradation — better to slightly over-allow than to block all traffic).

## Observability (Logs / Metrics / Alerts)

- **Structured logging:** Fastify already logs structured JSON (`pino`). Add request IDs, userId, and latency to every log line.
- **Metrics (Prometheus/Grafana):**
  - `http_requests_total` — counter by status code, method, endpoint
  - `http_request_duration_seconds` — histogram for latency percentiles (p50, p95, p99)
  - `rate_limit_rejections_total` — counter per userId bucket
  - `db_retry_total` — counter tracking retry attempts
  - `db_error_total` — counter for unrecoverable DB errors
- **Alerts:**
  - p99 latency > 200ms → warn
  - Error rate > 1% → page
  - Rate limit rejections spike → investigate abuse
  - DB retry rate > 10% → DB health issue
- **Distributed tracing:** Add OpenTelemetry spans for each DB call, rate limit check, and idempotency lookup.

## Failure Modes (DB Down / Partial Outages / Retries)

- **Transient DB failures:** Current implementation retries 3× with exponential backoff (100ms → 200ms → 400ms) + random jitter to prevent thundering herd.
- **DB completely down:** After all retries exhausted, return `503 Service Unavailable` with a `Retry-After` header. Do NOT queue writes in-memory (risk of data loss on crash).
- **Circuit breaker pattern:** If failure rate exceeds a threshold (e.g., >50% of requests in 30s), trip the circuit — fast-fail for 30s, then allow a probe request. Prevents cascading overload on a struggling DB.
- **Partial outages / read replicas:** Route `GET` queries to read replicas; only `POST` goes to the primary. If the primary is down, reads still work.
- **Idempotency on retry safety:** Because inserts use a UNIQUE constraint, client retries with the same `Idempotency-Key` are inherently safe — no duplicates even if the response was lost.

## 10k RPS Design Sketch (Infra & Cost Ballpark)

### Architecture
```
                          ┌──────────────┐
                          │   AWS ALB    │
                          │ (or Nginx)   │
                          └──────┬───────┘
                                 │
              ┌──────────────────┼──────────────────┐
              │                  │                  │
        ┌─────▼─────┐     ┌─────▼─────┐     ┌─────▼─────┐
        │  Node.js   │     │  Node.js   │     │  Node.js   │
        │ Instance 1 │     │ Instance 2 │     │ Instance 3 │
        │ (4 workers)│     │ (4 workers)│     │ (4 workers)│
        └─────┬──┬───┘     └─────┬──┬───┘     └─────┬──┬───┘
              │  │               │  │               │  │
              │  └───────┐      │  └───────┐      │  │
              │          │      │          │      │  │
        ┌─────▼───┐ ┌────▼──────▼──┐ ┌────▼──────▼──▼───┐
        │  Redis   │ │  PostgreSQL  │ │   PostgreSQL     │
        │ Cluster  │ │   Primary    │ │   Read Replica   │
        │ (limits  │ │  (writes)    │ │   (reads)        │
        │ + idem)  │ │              │ │                  │
        └──────────┘ └──────────────┘ └──────────────────┘
```

### Capacity Math
- **Fastify** benchmarks ~30k RPS on a single core for lightweight JSON handlers.
- 3 instances × 4 Node.js cluster workers = 12 workers → ~36k RPS capacity (3.6× headroom over 10k target).
- **PostgreSQL** (RDS db.r6g.xlarge): ~15k simple INSERT/s → sufficient for writes; reads go to replica.
- **Redis** (ElastiCache r6g.large): ~100k ops/s → handles both rate limit and idempotency checks trivially.

### Cost Estimate (AWS, monthly)
| Component | Spec | Est. Cost |
|-----------|------|-----------|
| 3× EC2 (c6g.large) | 2 vCPU, 4 GB | ~$150 |
| RDS PostgreSQL (multi-AZ) | db.r6g.xlarge | ~$400 |
| ElastiCache Redis | r6g.large, 2-node | ~$200 |
| ALB | ~10k RPS | ~$50 |
| **Total** | | **~$800/mo** |

### Key Design Decisions
1. Use **Node.js cluster mode** (or PM2) to saturate all CPU cores.
2. **Connection pooling** via `pg-pool` (pool size = 20 per worker).
3. **Write batching** — batch small signals into 50-row bulk inserts every 10ms to reduce DB round-trips by ~50×.
4. **Async insert queue** — if sub-100ms response time is critical, acknowledge the request after rate-limit + idempotency check, then insert asynchronously via an in-memory queue with WAL-based durability.
5. **Horizontal auto-scaling** — scale Node.js instances based on CPU (target 60%) and request queue depth.
