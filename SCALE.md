##Scale Plan

## Data model/indexes:

* `signals(id)` as primary key.
* Unique index on `idempotency_key` to guarantee atomic idempotency.
* Composite index on `(user_id, created_at)` for efficient user-specific queries.
* Partition/archive old signal data if dataset grows significantly.

## Idempotency across instances:

* Enforced using a database-level UNIQUE constraint on `idempotency_key`.
* Requests with the same idempotency key attempt an insert.
* If a unique constraint violation occurs, the existing record is returned.
* Prevents duplicates across concurrent requests, multiple application instances, and restarts.

## Rate limiting across instances:

* Current implementation uses in-memory counters and is suitable only for a single instance.
* For production, use Redis with atomic `INCR` and `EXPIRE` operations.
* Redis provides consistent rate limiting across all application instances behind a load balancer.

## Observability (logs/metrics/alerts):

* Structured JSON logging for all requests and errors.
* Metrics: request rate, latency, error rate, DB failures, retry counts, rate-limit violations.
* Health endpoint (`/healthz`) for uptime monitoring.
* Alerts on elevated error rates, DB connectivity failures, and latency spikes.

## Failure modes (DB down / partial outages / retries):

* Retry transient database failures using exponential backoff with jitter.
* Return HTTP 503 when retries are exhausted.
* Idempotency guarantees prevent duplicate records during retries.
* Health checks allow failed instances to be removed from load balancers.
* Consider circuit breakers to reduce pressure during prolonged outages.

## 10k RPS design sketch (infra & cost ballpark):

* Multiple stateless Fastify instances behind a load balancer.
* Redis cluster for shared rate limiting and caching.
* PostgreSQL with connection pooling, read replicas, and proper indexing.
* Horizontal scaling through containers (Docker/Kubernetes).
* Queue system (Kafka/RabbitMQ/SQS) for asynchronous workloads.
* Monitoring via Prometheus and Grafana.
* Estimated cloud cost: roughly $200–$1000/month depending on traffic, retention, and availability requirements.
