# Scale Plan — 10 k RPS Design

## Data Model & Indexes

| Table | Column(s) | Index | Rationale |
|-------|-----------|-------|-----------|
| `signals` | `user_id, created_at` | `idx_user_created` (B-tree, composite) | Fast range scan for `GET /v1/signals?userId=…&limit=…`. `created_at DESC` ordering is served directly. |
| `signals` | `idempotency_key` | `UNIQUE idx_idempotency_key` | O(1) lookup on POST for duplicate detection. UNIQUE constraint enforces atomicity — no application-level locking needed. |

**At scale (PostgreSQL):**
- Partition `signals` by `created_at` (monthly range partitions) for bounded index sizes and cheap data retention.
- Add `id BIGSERIAL` — auto-increment works under single-writer; for multi-writer, use ULIDs or Snowflake IDs.

---

## Idempotency Across Instances

**Current (single-process SQLite):** The `UNIQUE` constraint on `idempotency_key` prevents duplicates atomically via the insert-first pattern.

**Multi-instance design (PostgreSQL):**
1. Use `INSERT … ON CONFLICT (idempotency_key) DO NOTHING RETURNING *` — atomic upsert in a single round-trip.
2. If `RETURNING` is empty, `SELECT` the existing row.
3. Set a TTL (e.g., 24 h) on idempotency records to prevent unbounded growth — a cron job or pg_partman prunes expired keys.
4. Alternative: Use a dedicated Redis cache (`SETNX idempotency:{key} … EX 86400`) as a fast first-check before hitting the DB. Cache hit → return stored response. Cache miss → proceed with atomic DB insert.

---

## Rate Limiting Across Instances

**Current (single-process):** In-memory sliding-window-log per `userId`.

**Multi-instance design (Redis):**

```
-- Lua script for atomic sliding-window rate limit
MULTI
  ZREMRANGEBYSCORE rate:{userId} 0 {nowMs - windowMs}
  ZADD rate:{userId} {nowMs} {requestId}
  ZCARD rate:{userId}
  EXPIRE rate:{userId} {windowSec + 1}
EXEC
```

- Use a Redis sorted set per `userId` with timestamps as scores.
- Lua script ensures atomic ZREMRANGEBYSCORE + ZADD + ZCARD.
- EXPIRE provides self-cleaning (no manual garbage collection).
- Single Redis instance handles ~200k ops/s; at 10k RPS this is well within limits.
- For Redis HA: Sentinel or Cluster mode with read replicas.

**Fallback:** If Redis is down, fall back to a local in-memory limiter with a tighter rate (e.g., `RATE / num_instances`) — degraded but safe.

---

## Observability (Logs / Metrics / Alerts)

### Structured Logging
- Fastify's built-in Pino logger emits JSON logs (already configured).
- Every request logged with `request_id`, `userId`, `latency_ms`, `status_code`.
- Ship logs to ELK / Loki via Filebeat or Promtail.

### Metrics (Prometheus)
| Metric | Type | Labels |
|--------|------|--------|
| `http_requests_total` | counter | `method`, `route`, `status` |
| `http_request_duration_seconds` | histogram | `method`, `route` |
| `rate_limit_rejections_total` | counter | `userId` |
| `db_retries_total` | counter | `operation` |
| `db_errors_total` | counter | `operation`, `error_code` |
| `idempotency_hits_total` | counter | — |

### Alerts
- **P1:** `rate(http_requests_total{status="503"}[5m]) > 0.05` — DB failures above 5 %.
- **P2:** `rate(rate_limit_rejections_total[1m]) > 100` — abuse spike.
- **P3:** `histogram_quantile(0.99, http_request_duration_seconds) > 0.5` — tail latency > 500 ms.

---

## Failure Modes

### DB Down / Partial Outages
- **Retry with exponential backoff + jitter** (implemented in `src/retry.js`): 3 retries, base 50 ms, cap 500 ms.
- **Circuit breaker** (production addition): After N consecutive failures, open the circuit for M seconds, return 503 immediately without hitting the DB. Half-open after cooldown.
- **Dead-letter queue**: Failed writes go to a Redis list or SQS queue. A background worker replays them once the DB recovers. Idempotency keys guarantee no duplicates on replay.

### Retries & Idempotency Interaction
- The insert-first pattern ensures that even if a retry succeeds after a previous attempt already wrote, the UNIQUE constraint catches it and returns the existing row. **No duplicates, ever.**

### Network Partitions
- Each instance can serve cached health checks and rate limits locally.
- Write availability degrades gracefully: 503 responses with `Retry-After` header.

---

## 10 k RPS Design Sketch

### Architecture

```
                       ┌───────────┐
          Internet ──▶ │    ALB    │
                       └─────┬─────┘
                   ┌─────────┼─────────┐
                   ▼         ▼         ▼
              ┌────────┐┌────────┐┌────────┐
              │ Node 1 ││ Node 2 ││ Node N │  (ECS Fargate / k8s pods)
              └───┬────┘└───┬────┘└───┬────┘
                  │         │         │
             ┌────┴─────────┴─────────┴────┐
             │       Redis Cluster         │ ← rate limiting + idempotency cache
             └──────────────┬──────────────┘
                            │
             ┌──────────────┴──────────────┐
             │  PostgreSQL (RDS Multi-AZ)  │ ← primary data store
             │  + PgBouncer conn pool      │
             └─────────────────────────────┘
```

### Sizing

| Component | Spec | Rationale |
|-----------|------|-----------|
| **App nodes** | 4 × 2 vCPU / 4 GB (ECS Fargate) | Node.js single-threaded; 4 instances with cluster mode (2 workers each) = 8 workers. Each handles ~1.5k RPS. |
| **PostgreSQL** | `db.r6g.large` (2 vCPU, 16 GB), Multi-AZ | Connection pooling via PgBouncer (100 pool size). WAL + synchronous_commit=off for write throughput. |
| **Redis** | `cache.r6g.large` (2 vCPU, 13 GB) | Single shard handles 200k ops/s. Rate limit + idempotency cache. |
| **ALB** | Standard AWS ALB | Scales automatically. |

### Cost Ballpark (AWS us-east-1, monthly)

| Component | Monthly Cost |
|-----------|-------------|
| 4 × Fargate (2 vCPU, 4 GB) | ~$260 |
| RDS r6g.large Multi-AZ | ~$350 |
| ElastiCache r6g.large | ~$200 |
| ALB + data transfer | ~$100 |
| **Total** | **~$910/mo** |

### Key Optimizations for 10k RPS
1. **Connection pooling** (PgBouncer): Limits DB connections to ~100 despite thousands of concurrent requests.
2. **Batch inserts**: Accumulate signals in a local buffer, flush every 50ms or 100 items — reduces DB round-trips 10-100×.
3. **Read replicas**: Route `GET /v1/signals` to read replicas, keeping writes on the primary.
4. **Response caching**: Cache `GET` results in Redis with 5s TTL for high-traffic users.
5. **Horizontal auto-scaling**: CPU-based ECS auto-scaling policy (target 60% CPU utilization).
