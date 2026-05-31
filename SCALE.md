# Scale Plan (10k RPS)

## Data Model / Indexes
- `signals(user_id, created_at)` index already covers list queries.
- `idempotency_key UNIQUE` enforces dedup at DB level — no application-layer races.
- Shard by `user_id` hash once rows exceed ~100M.

## Idempotency Across Instances
Single node: SQLite UNIQUE constraint + INSERT OR IGNORE handles races atomically.
Multi-instance: Use Redis `SET key response NX PX 86400000`. First writer wins; all others read stored response. 24h TTL is typical.

## Rate Limiting Across Instances
Single node: SQLite atomic upsert on `rate_limits` table works correctly.
Multi-instance: Replace with Redis `INCR userId:window` + `EXPIREAT`. Atomic, O(1), shared across nodes. Lua script if you need sliding window.

## Observability
- Structured JSON logs via Fastify (already in place) → ship to Loki/Datadog.
- Expose `/metrics` (Prometheus): request rate, p99 latency, rate-limit hit %, DB errors, retry count.
- Alert on: error rate > 1%, p99 > 200ms, DB pool exhaustion.

## Failure Modes
- Transient DB errors: exponential backoff with jitter, 3 attempts (50ms → 100ms → 200ms). 503 after exhaustion.
- DB down: circuit breaker, half-open probe after 5s.
- No duplicate on retry: `maybeFail()` throws before INSERT, so retrying is always safe. Idempotency key's UNIQUE constraint handles the edge cases.

## 10k RPS Design
- **App**: 4–8 Node.js instances (2 vCPU each) behind an L7 load balancer.
- **DB**: PostgreSQL with pgBouncer (50–100 connections). Read replica for GET queries.
- **Redis**: Rate limit counters + idempotency store. ElastiCache `cache.t3.micro` handles millions of ops/sec.
- **Optional async writes**: SQS/Kafka queue in front of DB to absorb write spikes.
- **Cache**: Redis with 5s TTL on GET /v1/signals per userId.
- **Cost estimate**: ~$300–500/mo (4 app nodes + RDS + ElastiCache + ALB).
