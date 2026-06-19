# Scale Plan

- Data model/indexes:
  Use a unique index on idempotency_key and an index on (user_id, created_at) for fast lookups and listing.

- Idempotency across instances:
  Store idempotency keys in the database with a UNIQUE constraint. On duplicate requests, return the existing resource instead of creating a new one.

- Rate limiting across instances:
  Replace the in-memory Map with Redis. Use atomic Redis INCR + EXPIRE operations so all application instances share the same rate limits.

- Observability (logs/metrics/alerts):
  Structured logs, Prometheus metrics, Grafana dashboards, health checks, and alerts for error rates, latency, and database failures.

- Failure modes (DB down / partial outages / retries):
  Use exponential backoff with jitter for transient database failures. Return 503 when retries are exhausted. Add circuit breakers in production.

- 10k RPS design sketch (infra & cost ballpark):
  Load Balancer → Multiple Fastify instances → Redis (rate limiting/cache) → PostgreSQL primary with read replicas. Horizontal scaling, connection pooling, monitoring, and queues (Kafka/RabbitMQ/SQS) for asynchronous workloads.# Scale Plan (fill this)
- Data model/indexes:
- Idempotency across instances:
- Rate limiting across instances:
- Observability (logs/metrics/alerts):
- Failure modes (DB down / partial outages / retries):
- 10k RPS design sketch (infra & cost ballpark):
