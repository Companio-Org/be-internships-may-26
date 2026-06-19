
# Scale Plan

## Data model/indexes

The existing `(user_id, created_at)` index supports efficient retrieval of a user's signals. A UNIQUE constraint on `idempotency_key` prevents duplicate records from being created for the same request.

## Idempotency across instances

Idempotency is enforced at the database level using the UNIQUE constraint on `idempotency_key`. If multiple requests with the same key arrive simultaneously, only one insert succeeds and the existing record is returned. This approach works across multiple application instances and survives restarts.

## Rate limiting across instances

The current implementation uses an in-memory Map and works correctly for a single application instance. In production, Redis can be used with atomic `INCR` and `EXPIRE` operations to maintain shared rate-limit counters across all instances.

## Observability

Track request count, response latency, rate-limit violations, and database errors. Structured logs can be collected centrally, while metrics can be monitored using tools such as Prometheus and Grafana.

## Failure modes

Transient database failures are handled using retries with exponential backoff and jitter. Constraint violations are not retried. If the database remains unavailable after retries, the service returns a 503 response.

## 10k RPS design

Deploy multiple Fastify instances behind a load balancer. Use Redis for distributed rate limiting and PostgreSQL with connection pooling for persistence. For high write volumes, introduce a message queue to buffer requests and smooth traffic spikes. This architecture allows horizontal scaling while maintaining idempotency and reliability.
