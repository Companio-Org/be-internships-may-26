# Scale Plan (10k RPS)

## Data model/indexes

**signals**

* `id BIGSERIAL PRIMARY KEY`
* `user_id TEXT NOT NULL`
* `type TEXT NOT NULL`
* `payload TEXT NOT NULL`
* `idempotency_key TEXT`
* `created_at TIMESTAMP NOT NULL`

**idempotency_keys**

* `key TEXT PRIMARY KEY`
* `request_hash TEXT NOT NULL`
* `signal_id BIGINT NOT NULL`
* `created_at TIMESTAMP NOT NULL`

Indexes:

* `INDEX(user_id, created_at DESC)` for signal listing.
* `PRIMARY KEY(key)` for idempotency lookups.
* `UNIQUE(idempotency_key)` on signals as a safety net.
* Partition `signals` by time (monthly) as data grows.

---

## Idempotency across instances

Idempotency is enforced at the database layer, not in application memory.

A dedicated `idempotency_keys` table stores the key and the associated signal ID.

Requests use `INSERT ... ON CONFLICT` so concurrent requests with the same key can't create duplicates. This is the critical invariant — never check-then-insert.

All instances share the same database, so correctness holds across:

* Multiple service instances
* Concurrent requests
* Process restarts
* Client retries

Old keys can be cleaned up after 24h via a cron job.

---

## Rate limiting across instances

Use Redis for production rate limiting.

Key format:

```
ratelimit:{userId}:{minuteWindow}
```

`INCR` is atomic, so it's correct under concurrency. Each key gets a 60s TTL via `EXPIRE`. Can combine in a Lua script:

```lua
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], 60)
end
return count
```

All instances share the same Redis, so limits are consistent regardless of which instance handles the request.

For stricter burst control, move to sliding-window with Lua scripts. Fixed-window is good enough for most cases.

---

## Observability (logs/metrics/alerts)

**Logs**: Structured JSON (Fastify already does this), with request ID and user ID on every line.

**Metrics**: Request count, latency (p50/p95/p99), rate-limit rejections, DB query latency, retry counts, error rates.

**Alerts**: Error rate > 1% for 5 min, p99 > 500ms, DB or Redis down, connection pool exhaustion.

Add OpenTelemetry for distributed tracing if needed.

---

## Failure modes (DB down / partial outages / retries)

**DB down**: Return 503. Retry transient errors with exponential backoff + jitter. Don't retry validation errors.

**Partial outage**: `/healthz` lets the LB drop unhealthy instances. Remaining ones keep serving.

**Client retries**: Idempotency keys prevent duplicates. Same key always returns the same resource.

**Redis down**: Fail closed (reject with 503) or fall back to a conservative in-memory limit, depending on requirements.

---

## 10k RPS design sketch (infra & cost ballpark)

```
Clients
   |
Load Balancer
   |
API Service (5-10 stateless instances)
   |
   +--> Redis Cluster (rate limiting)
   |
   +--> PostgreSQL Primary
             |
             +--> Read Replicas
```

* Stateless API behind LB — any instance handles any request.
* Redis for distributed rate limiting (atomic INCR, cluster mode for sharding).
* PostgreSQL with connection pooling (PgBouncer) and read replicas for GET endpoints.
* Queue (SQS/Kafka) for async downstream work if needed.

Rough cost (AWS):

| Component | Spec | ~Cost/mo |
|---|---|---|
| API (Fargate) | 5-10 instances | ~$150 |
| PostgreSQL (RDS) | primary + 1 replica | ~$400 |
| Redis (ElastiCache) | 3-node cluster | ~$300 |
| ALB | 10k RPS | ~$50 |
| **Total** | | **~$900** |

Varies by region and pricing model.
