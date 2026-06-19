# Scale Plan — 10k RPS Design

## Data Model & Indexes

| Table | Column | Index | Purpose |
|-------|--------|-------|---------|
| `signals` | `idempotency_key` | `UNIQUE` | O(1) dedup lookups, enforces atomic uniqueness |
| `signals` | `(user_id, created_at)` | Composite B-tree | Fast user-scoped time-ordered queries |
| `signals` | `created_at` | B-tree | TTL cleanup / retention jobs |

At 10k RPS the DB moves from SQLite to **PostgreSQL** (or CockroachDB for auto-sharding).

- Partition the `signals` table by `created_at` (range partitioning, monthly). Old partitions are dropped cheaply for retention.
- Add `user_id` hash partitioning if write-hot users become a bottleneck.

---

## Idempotency Across Instances

**Current (single-instance):** SQLite UNIQUE constraint on `idempotency_key` with insert-first strategy — the DB rejects duplicates atomically.

**Multi-instance approach:**

1. **PostgreSQL `INSERT ... ON CONFLICT DO NOTHING`** — Each instance writes directly; the DB enforces uniqueness. On conflict the app issues a `SELECT` by key. Zero coordination required between app instances.
2. **Redis idempotency cache (optional fast-path):** Before hitting the DB, check `SET NX EX` on `idem:<key>` with a 24h TTL. If the key exists, return cached response. This offloads the hot-path read to Redis.
3. **TTL-based cleanup:** Idempotency keys expire after 24h (configurable). A background job or Postgres `pg_cron` removes stale rows.

Race-safety: `INSERT ... ON CONFLICT` is a single atomic statement — no check-then-insert gap, no distributed locks needed.

---

## Rate Limiting Across Instances

**Current (single-instance):** In-memory sliding window (array of timestamps per userId).

**Multi-instance approach — Redis sliding window:**

```
-- Lua script (atomic on Redis)
MULTI
  ZREMRANGEBYSCORE  rate:{userId}  0  {windowStart}
  ZADD              rate:{userId}  {now}  {requestId}
  ZCARD             rate:{userId}
  PEXPIRE           rate:{userId}  60000
EXEC
```

- `ZCARD` result ≤ limit → allowed.
- Sorted set of timestamps; `ZREMRANGEBYSCORE` prunes expired entries.
- Entire op is atomic within Redis, so concurrent requests across N instances see a consistent count.
- Fallback: if Redis is down, degrade to local in-memory limiter (fail-open or fail-closed per policy).

---

## Observability (Logs / Metrics / Alerts)

| Layer | Tool | What |
|-------|------|------|
| Structured logging | Pino (Fastify default) | Request ID, userId, latency, errors |
| Metrics | Prometheus + `prom-client` | `http_requests_total`, `http_request_duration_seconds`, `rate_limit_hits_total`, `db_retry_count`, `db_error_total` |
| Dashboards | Grafana | p50/p95/p99 latency, RPS, error rate, rate-limit ratio |
| Alerts | Grafana / PagerDuty | Error rate > 1%, p99 > 500ms, DB retry rate spike |
| Tracing | OpenTelemetry → Jaeger | End-to-end per-request spans (HTTP → rate-limit → DB) |

---

## Failure Modes

### DB Down / Partial Outage

- **Retry with exponential backoff + jitter** (already implemented): base 50ms, max 3 retries, full jitter to avoid thundering herd.
- **Circuit breaker** (enhancement): After N consecutive failures within T seconds, open the circuit and return 503 immediately for a cooldown period, then half-open → test → close.
- **Write-ahead queue** (advanced): On DB failure, enqueue writes to a durable message queue (e.g., SQS, Kafka). A consumer drains the queue when the DB recovers. Idempotency keys prevent duplicates on replay.

### Partial Outages / Network Partitions

- Health checks (`/healthz`) include DB ping. Load balancer removes unhealthy instances.
- Graceful shutdown: drain in-flight requests before stopping.

### Retries & Idempotency Interaction

- Retries at the app layer never create duplicates because `INSERT ... ON CONFLICT` is atomic.
- Client retries are safe when `Idempotency-Key` is provided — the same key always returns the same resource.

---

## 10k RPS Design Sketch

### Architecture

```
                         ┌──────────────┐
    Client traffic ──►   │   AWS ALB    │
                         └──────┬───────┘
                                │  (round-robin)
              ┌─────────────────┼─────────────────┐
              ▼                 ▼                  ▼
     ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
     │  App (ECS)   │  │  App (ECS)   │  │  App (ECS)   │
     │  Fastify     │  │  Fastify     │  │  Fastify     │
     └──────┬───────┘  └──────┬───────┘  └──────┬───────┘
            │                 │                  │
            ▼                 ▼                  ▼
     ┌─────────────────────────────────────────────────┐
     │         Redis Cluster (ElastiCache)             │
     │  • Rate limiting (sorted-set sliding window)    │
     │  • Idempotency cache (SET NX EX, 24h TTL)       │
     └─────────────────────────────────────────────────┘
            │                 │                  │
            ▼                 ▼                  ▼
     ┌─────────────────────────────────────────────────┐
     │       PostgreSQL (RDS Multi-AZ)                 │
     │  • Connection pool: pgBouncer (200 conns)       │
     │  • UNIQUE on idempotency_key                    │
     │  • Range-partitioned by created_at              │
     └─────────────────────────────────────────────────┘
```

### Capacity Planning

| Component | Spec | Rationale |
|-----------|------|-----------|
| App instances | 3–5 × ECS Fargate (2 vCPU, 4 GB) | Node.js single-threaded; each handles ~2–3k RPS |
| Redis | ElastiCache `cache.r6g.large` (2 nodes, cluster mode) | Rate-limit + idempotency cache, <1ms latency |
| PostgreSQL | RDS `db.r6g.xlarge` Multi-AZ, 1 read replica | Handles ~10k writes/s with connection pooling |
| pgBouncer | 200 pool size, transaction mode | Avoids connection exhaustion |
| Load Balancer | AWS ALB | TLS termination, health checks, auto-scaling integration |

### Cost Ballpark (AWS, us-east-1)

| Component | Monthly estimate |
|-----------|-----------------|
| 4 × ECS Fargate | ~$120 |
| ElastiCache (2 nodes) | ~$200 |
| RDS xlarge Multi-AZ | ~$500 |
| ALB + data transfer | ~$80 |
| **Total** | **~$900/mo** |

### Key Optimizations

1. **Connection pooling** (pgBouncer): prevents connection exhaustion at high concurrency.
2. **Batch inserts**: Buffer signals in-memory for ~10ms, then batch INSERT. Reduces DB round-trips by 10–50×.
3. **Async write path**: Return 202 Accepted + enqueue to Kafka/SQS. Consumer writes to DB. Decouples request latency from DB latency.
4. **Read replicas**: Route GET queries to read replicas. Writes go to primary.
5. **Idempotency key TTL**: Auto-expire keys after 24h to bound table growth.
6. **Horizontal auto-scaling**: ECS auto-scales on CPU/request-count metrics.
