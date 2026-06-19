# Scale Plan (10k RPS)

## Data model/indexes

Database table: signals

Indexes:

- PRIMARY KEY (id)
- INDEX idx_user_created (user_id, created_at)
- UNIQUE(idempotency_key)

These indexes allow efficient retrieval of user signals and guarantee idempotency.

---

## Idempotency across instances

Use a database-level UNIQUE constraint on idempotency_key.

Never use a check-then-insert pattern.

All application instances share the same database.

If concurrent requests arrive with the same Idempotency-Key:

- First request inserts successfully.
- Duplicate requests hit the UNIQUE constraint.
- Existing resource is returned.

This guarantees correctness across restarts and multiple instances.

---

## Rate limiting across instances

Current implementation uses in-memory counters.

For production and multi-instance deployments, move counters to Redis.

Redis key format:

rate:<userId>

Store:

- request count
- expiry time (60 seconds)

Use atomic Redis INCR and EXPIRE operations.

Benefits:

- Works across all instances.
- Supports horizontal scaling.
- Prevents race conditions.

---

## Observability (logs/metrics/alerts)

Logging:

- Structured JSON logs using Pino.

Metrics:

- Request latency
- Request throughput
- Error rate
- Database failures
- Rate-limit events

Monitoring:

- Prometheus

Dashboards:

- Grafana

Alerts:

- High 5xx error rate
- High DB latency
- High memory usage
- Redis unavailable

---

## Failure modes (DB down / partial outages / retries)

Transient database failures:

- Exponential backoff
- Random jitter
- Maximum 5 retries

Database unavailable:

- Return HTTP 503

Duplicate requests:

- Prevented by UNIQUE(idempotency_key)

Service restart:

- Safe because data is persisted in SQLite.

---

## 10k RPS design sketch (infra & cost ballpark)

Architecture:

Load Balancer

↓

4 Fastify application instances

↓

Redis cluster

↓

Primary database

↓

Monitoring stack

Approximate monthly cost:

Application servers: $80-$120

Redis: $20-$40

Managed database: $40-$60

Monitoring: $10-$20

Estimated total:

$150-$250 per month

This architecture can sustain approximately 10,000 requests per second with horizontal scaling.