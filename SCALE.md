# Scale Plan

## Data model/indexes

The current database uses:

* Primary Key on `id`
* Unique constraint on `idempotency_key`
* Index on `(user_id, created_at)`

The unique idempotency key helps prevent duplicate requests and the user index helps fetch recent signals quickly.

For larger systems, PostgreSQL can be used instead of SQLite while keeping the same indexing strategy.

---

## Idempotency across instances

To avoid duplicate records, idempotency is handled using a unique constraint on `idempotency_key`.

The implementation uses an atomic insert (`INSERT OR IGNORE`) so that even if multiple requests with the same idempotency key arrive at the same time, only one record is created.

If a duplicate request is received, the existing resource is returned instead of creating a new one.

---

## Rate limiting across instances

The current implementation stores rate limit information in memory, which works for a single application instance.

For a multi-instance deployment, Redis can be used to store rate limit counters. This allows all application instances to share the same rate limit data and enforce limits consistently.

---

## Observability (logs/metrics/alerts)

Useful metrics would include:

* Number of requests
* Response times
* Error rates
* Rate-limited requests
* Database failures

Application logs can be used to track requests and identify failures. Alerts can be configured for high error rates or database issues.

---

## Failure modes (DB down / partial outages / retries)

The application retries database operations when transient failures occur.

An exponential backoff strategy with a small random delay (jitter) is used before retrying.

If all retry attempts fail, the API returns a `503 Service Unavailable` response.

This helps improve reliability during temporary database issues.

---

## 10k RPS design sketch (infra & cost ballpark)

For handling higher traffic, the architecture could be:

Client
Load Balancer
Multiple Fastify Instances
Redis
PostgreSQL

Possible improvements:

* Horizontal scaling with multiple application instances
* Redis for distributed rate limiting
* Connection pooling for database access
* Read replicas for heavy read traffic
* Message queues (Kafka/RabbitMQ) for asynchronous processing

The exact infrastructure cost depends on the cloud provider and workload, but this approach would allow the service to scale much better than a single server setup.
