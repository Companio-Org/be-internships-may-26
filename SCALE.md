# Scale Plan

- Data model/indexes:
  - UNIQUE index on idempotency_key.
  - Index on (user_id, created_at).

- Idempotency across instances:
  - Store idempotency keys in the database.
  - Use atomic inserts with UNIQUE constraints.
  - Return existing resource on duplicate key.

- Rate limiting across instances:
  - Use Redis with atomic INCR and EXPIRE.
  - Shared counters across all instances.

- Observability:
  - Structured logs.
  - Metrics for request rate, latency and errors.
  - Alerts on high error rates and DB failures.

- Failure modes:
  - Retry with exponential backoff.
  - Graceful 503 responses.
  - Circuit breaker for repeated DB failures.

- 10k RPS design:
  - Fastify instances behind a load balancer.
  - Redis for rate limiting.
  - PostgreSQL for persistence.
  - Read replicas and connection pooling.
  - Queue system (Kafka/RabbitMQ) for async workloads.