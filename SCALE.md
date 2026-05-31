# Scale Plan (10k RPS)

## Data model/indexes
- UNIQUE index on `idempotency_key` to guarantee atomic idempotency.
- Composite index on `(user_id, created_at)` for efficient signal retrieval.
- Partition large datasets by time or user ranges if growth becomes significant.

## Idempotency across instances
- Use a database-level UNIQUE constraint on `idempotency_key`.
- Follow an insert-first approach instead of check-then-insert.
- On duplicate key violation, fetch and return the existing record.
- Works across multiple instances and survives restarts.

## Rate limiting across instances
- Current implementation uses in-memory counters for simplicity.
- Production deployment would use Redis with a token bucket or sliding-window algorithm.
- Redis Lua scripts provide atomic updates and consistent behavior across all API instances.

## Observability (logs/metrics/alerts)
- Structured JSON logging.
- Metrics for request rate, latency, error rate, rate-limit hits, and DB failures.
- Alerts on elevated error rates, high latency, and database connectivity issues.

## Failure modes (DB down / partial outages / retries)
- Retry transient database failures with exponential backoff and jitter.
- Use circuit breakers to prevent cascading failures.
- Return graceful 503 responses when dependencies are unavailable.
- Idempotency guarantees prevent duplicate records during retries.

## 10k RPS design sketch (infra & cost ballpark)
- Stateless Fastify API instances behind a load balancer.
- Redis cluster for rate limiting and caching.
- PostgreSQL primary + read replicas for persistence.
- Connection pooling and horizontal autoscaling.
- Optional Kafka/RabbitMQ queue for asynchronous processing.
- Expected deployment: 4–10 API instances depending on traffic profile and latency requirements.