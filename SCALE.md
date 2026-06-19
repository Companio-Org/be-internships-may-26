# Scale Plan -- 10,000 RPS Target

## Data Model and Indexes

Current schema uses SQLite with:
- `signals` table with `id` (PK), `user_id`, `type`, `payload`, `idempotency_key` (UNIQUE), `created_at`.
- Composite index on `(user_id, created_at)` for efficient per-user listing with ORDER BY.
- UNIQUE constraint on `idempotency_key` enables atomic INSERT OR IGNORE for idempotency.

At scale, migrate to PostgreSQL:
- Replace `INTEGER PRIMARY KEY AUTOINCREMENT` with `BIGSERIAL` or UUID v7 (time-sortable).
- Add a partial unique index: `CREATE UNIQUE INDEX idx_idem ON signals(idempotency_key) WHERE idempotency_key IS NOT NULL` to avoid indexing NULL keys.
- Partition the `signals` table by `created_at` (range partitioning, weekly or daily) for efficient pruning and query locality.
- Consider a separate `idempotency_keys` table with TTL-based expiry (e.g., 24h) to bound storage growth.

## Idempotency Across Instances

The current implementation uses `INSERT OR IGNORE` against a DB-level UNIQUE constraint. This is already safe across multiple application instances because the constraint is enforced server-side by the database, not in application memory.

At scale with PostgreSQL:
- Use `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING *` combined with a follow-up SELECT for the atomic upsert pattern.
- Alternatively, use a dedicated idempotency store in Redis with `SET NX EX` (set-if-not-exists with TTL). This offloads the hot-path check from the primary DB and enables sub-millisecond lookups.
- Idempotency keys should expire after a bounded window (e.g., 24 hours) to prevent unbounded index growth.

## Rate Limiting Across Instances

The current implementation uses an in-memory sliding window log. This works for a single process but does not share state across instances.

Multi-instance approach:
- Replace the in-memory Map with a Redis-backed sliding window using Sorted Sets (ZSET):
  - Key: `ratelimit:{userId}`
  - Score: request timestamp in milliseconds
  - On each request: `ZREMRANGEBYSCORE` to prune expired entries, `ZCARD` to count, `ZADD` to record.
  - Wrap in a Redis pipeline or Lua script for atomicity.
- Alternative: Use a token bucket implemented via two Redis keys (tokens + last_refill_time) with a Lua script for atomic check-and-decrement.
- Set a TTL on each rate limit key equal to the window size (60s) so Redis auto-prunes idle users.
- Expected overhead: ~0.1ms per rate limit check at Redis, negligible at 10k RPS.

## Observability (Logs, Metrics, Alerts)

Structured logging:
- Already using Fastify's built-in pino logger with JSON output.
- Add request ID propagation (`x-request-id` header) for end-to-end tracing.
- Log rate-limit rejections and DB retry attempts at `warn` level.

Metrics (Prometheus / OpenTelemetry):
- `http_requests_total` -- counter by method, path, status_code.
- `http_request_duration_seconds` -- histogram by path.
- `rate_limit_rejections_total` -- counter by userId (be cautious of cardinality).
- `db_retry_attempts_total` -- counter.
- `db_errors_total` -- counter by error_code.

Alerts:
- P99 latency > 200ms.
- Error rate (5xx) > 1% of traffic.
- Rate limit rejection spike (>10x baseline) may indicate abuse or misconfigured limits.
- DB connection pool exhaustion.
- Circuit breaker open events.

## Failure Modes (DB Down, Partial Outages, Retries)

### Transient DB Failures
- Current: exponential backoff with full jitter, 3 retries, base delay 50ms.
- At scale: add a circuit breaker (e.g., `opossum` library) that opens after N consecutive failures, returning 503 immediately without hitting the DB. Half-open probe after a configurable cool-down (e.g., 5s).

### Full DB Outage
- Return 503 with `Retry-After` header.
- If write availability is critical, queue signals in Redis or a durable message broker (Kafka, SQS) and drain to DB on recovery. This trades consistency for availability.

### Partial Outages (Read Replica Lag)
- Route reads to replicas, writes to primary.
- Accept stale reads (eventual consistency) for the GET endpoint.
- Idempotency checks must always hit the primary to avoid false negatives.

### Retry Safety
- Retries are safe because:
  - Idempotent writes use `INSERT OR IGNORE` -- re-executing produces no duplicates.
  - Non-idempotent writes (no key) are only retried on transient DB errors before the INSERT succeeds, so no row is ever half-committed and then retried.

## 10,000 RPS Design Sketch

### Architecture

```
                         [Load Balancer]
                        /       |       \
                   [App 1]  [App 2]  [App N]   (stateless Node.js instances)
                       \       |       /
                  [Redis Cluster]              (rate limit + idempotency cache)
                       \       |       /
                  [PostgreSQL Primary]         (writes)
                       |
                  [Read Replicas x2]           (GET /v1/signals)
```

### Compute
- 4-6 Node.js instances behind a load balancer (round-robin or least-connections).
- Each instance handles ~2,000-2,500 RPS. Node.js single-threaded event loop is sufficient for I/O-bound work at this scale.
- Use `cluster` module or container orchestration (ECS, Kubernetes) for horizontal scaling.

### Data Layer
- PostgreSQL 15+ on a db.r6g.xlarge (4 vCPU, 32 GB RAM) handles 10k simple INSERT/SELECT operations comfortably.
- Connection pooling via PgBouncer (transaction mode) to limit backend connections to ~100 while serving thousands of concurrent requests.
- 2 read replicas for GET traffic, reducing load on the primary.
- WAL-level replication, ~100ms lag acceptable for read queries.

### Caching and Queues
- Redis 7 cluster (cache.r6g.large) for:
  - Rate limit state (ZSET per user).
  - Idempotency key cache (SET NX EX 86400) -- avoids hitting PG for duplicate detection on hot paths.
- Optional: under extreme burst (>10k sustained), buffer writes through a message queue (Kafka or SQS) with a consumer fleet draining to PostgreSQL. Adds ~200ms write latency but decouples throughput from DB capacity.

### Cost Ballpark (AWS, us-east-1, monthly)
- 3x c6g.large app instances (ECS Fargate): ~$150
- 1x db.r6g.xlarge PostgreSQL RDS (Multi-AZ): ~$500
- 2x db.r6g.large read replicas: ~$400
- 1x cache.r6g.large Redis (ElastiCache): ~$200
- ALB + data transfer: ~$100
- **Total: ~$1,350/month** for sustained 10k RPS with high availability.

### Capacity Headroom
- This architecture can burst to ~25k RPS by adding app instances (stateless, fast to scale) and leveraging Redis as the primary bottleneck absorber.
- Beyond 50k RPS: shard PostgreSQL by userId hash, add Kafka for async writes, move to multi-region.
