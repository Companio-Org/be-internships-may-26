# Scale Plan

## Data model / indexes
- `signals(user_id, created_at)` index for list queries.
- Unique index on `idempotency_key` for dedup at write time.
- Rate buckets keyed by `user_id` with fixed 1-minute window counters.

At 10k RPS, move to Postgres (or similar) with connection pooling (PgBouncer) and read replicas for `GET /v1/signals`.

## Idempotency across instances
- DB unique constraint on `idempotency_key` + `INSERT ... ON CONFLICT DO NOTHING`, then read back the row.
- Concurrent writers can't create duplicates; losers fetch the winner's row.
- For very hot keys, optional Redis cache (`SET idem:<key> <signal_id> NX EX 86400`) in front of DB to cut read load on replays.

## Rate limiting across instances
- Current code stores counters in SQLite so multiple app instances sharing one DB stay consistent.
- At scale, swap to Redis `INCR` with TTL per user window, or a dedicated rate-limit service (Envoy/local token bucket).
- Per-user serialization isn't needed when the counter lives in shared storage.

## Observability
- Request logs with `userId`, status, latency, idempotency hit/miss.
- Metrics: RPS, 429 rate, 503/DB retry count, p95 insert latency.
- Alert on sustained 503s or retry exhaustion.

## Failure modes
- Transient DB errors: exponential backoff + jitter, max ~5 attempts; idempotency key prevents duplicate rows on retry.
- Hard DB outage: return 503, clients retry with same `Idempotency-Key`.
- Partial outage (one AZ): load balancer health checks, drain bad nodes.

## 10k RPS sketch
- 4–8 stateless API pods behind ALB/NLB.
- Postgres primary + 2 read replicas; ~50 pooled connections per pod.
- Redis cluster for rate limits + idempotency cache.
- Optional SQS/Kafka for async signal ingestion if writes spike; API returns 202 with idempotency still enforced at enqueue.
- Rough cost (AWS): ~$800–1500/mo for modest instances + managed Postgres + Redis at this tier.
