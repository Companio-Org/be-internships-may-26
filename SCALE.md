# Scale Plan

## Data model / indexes

### Signals table

```sql
CREATE TABLE signals (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMP NOT NULL
);
```

Indexes:

```sql
CREATE UNIQUE INDEX idx_signals_idempotency
ON signals(idempotency_key);

CREATE INDEX idx_signals_user_created
ON signals(user_id, created_at DESC);
```

The unique idempotency index guarantees that duplicate requests cannot create multiple records, even under concurrent requests or service restarts.

The `(user_id, created_at)` index supports efficient retrieval of a user's recent signals.

---

## Idempotency across instances

Idempotency must be enforced at the database layer rather than in application memory.

Each request may include an `Idempotency-Key`.

The service performs an atomic insert using a unique constraint on `idempotency_key`.

If another instance has already processed the same key:

1. The insert fails with a unique constraint violation.
2. The existing record is fetched.
3. The original resource is returned.

Because the database is the source of truth, the behavior remains correct across multiple service instances, concurrent requests, deployments, and restarts.

---

## Rate limiting across instances

The current implementation uses local process memory and is suitable only for a single instance.

For production deployments, rate limiting should be moved to Redis.

Recommended approach:

* Key format: `rate_limit:{userId}`
* Atomic `INCR`
* Expiration: 60 seconds
* Reject requests when count exceeds configured limit

Redis provides shared state across all application instances and guarantees correct behavior during bursts and parallel requests.

For very high traffic, a token bucket or sliding-window implementation using Redis Lua scripts can provide more precise control.

---

## Observability (logs / metrics / alerts)

Structured logs:

* request_id
* user_id
* status_code
* latency_ms
* idempotency_key
* retry_count

Metrics:

* requests_per_second
* p50 / p95 / p99 latency
* error_rate
* rate_limited_requests
* database_errors
* retry_attempts
* idempotency_hits

Alerts:

* sustained 5xx error rate
* elevated database latency
* Redis unavailable
* unusually high retry volume
* traffic spikes above expected thresholds

Metrics can be exported through Prometheus and visualized with Grafana.

---

## Failure modes (DB down / partial outages / retries)

Transient database failures are handled using exponential backoff with jitter.

Retryable errors:

* database busy
* temporary lock contention
* network interruptions (for external databases)

If retries are exhausted:

* write requests return `503 Service Unavailable`
* duplicate records are never created
* callers can safely retry using the same idempotency key

Circuit breakers can be added to prevent cascading failures during prolonged database outages.

---

## 10k RPS design sketch

### API Layer

* Fastify application
* Stateless containers
* Horizontal scaling behind a load balancer
* 10–20 application instances depending on payload size and latency requirements

### Rate Limiting

* Redis cluster
* Atomic counters or Lua-based token bucket

### Database

Primary PostgreSQL cluster:

* connection pooling (PgBouncer)
* read replicas for GET traffic
* partitioning if signal volume becomes very large

### Caching

Redis for:

* rate limiting
* hot idempotency lookups
* frequently accessed reads

### Async Processing

For expensive downstream processing:

```
Client
  ↓
API
  ↓
Kafka / SQS
  ↓
Worker Pool
  ↓
PostgreSQL
```

This prevents long-running work from impacting request latency.

### Ballpark Infrastructure

For approximately 10k requests/second:

* 10–20 API instances
* Redis cluster (3 nodes)
* PostgreSQL primary + replicas
* Managed load balancer
* Monitoring stack (Prometheus/Grafana)

Estimated cloud cost: roughly $500–$2,000/month depending on region, retention requirements, traffic patterns, and database size.
