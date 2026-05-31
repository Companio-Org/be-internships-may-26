# Scale Plan

## Data model/indexes

Current schema:

* `id` (Primary Key)
* `user_id`
* `type`
* `payload`
* `idempotency_key` (UNIQUE)
* `created_at`

Indexes:

* `PRIMARY KEY(id)`
* `UNIQUE(idempotency_key)` for atomic idempotency
* `INDEX(user_id, created_at)` for efficient signal retrieval

For larger datasets, additional partitioning or sharding can be introduced based on `user_id`.

---

## Idempotency across instances

The service uses a database-level unique constraint on `idempotency_key`.

Request flow:

1. Client sends request with `Idempotency-Key`.
2. Service attempts database insert.
3. If insert succeeds, return the newly created resource.
4. If a UNIQUE constraint violation occurs, fetch and return the existing resource.

This approach avoids check-then-insert race conditions and remains correct even when multiple application instances process requests concurrently or after service restarts.

---

## Rate limiting across instances

The current implementation uses an in-memory fixed-window rate limiter for simplicity.

For production deployment:

* Use Redis as a centralized rate-limit store.
* Maintain counters using atomic `INCR` operations.
* Set expiration using `EXPIRE 60`.

Example key:

```text
rl:{userId}:{minute}
```

This guarantees correct rate limiting across multiple servers and prevents users from bypassing limits by hitting different instances.

---

## Observability (logs/metrics/alerts)

### Logging

* Structured JSON logs
* Request IDs for tracing
* Error logs with context and stack traces

### Metrics

* Request count
* Request latency (p50, p95, p99)
* Rate-limit rejections
* Database errors
* Retry attempts
* Success/error rates

### Monitoring

* Prometheus for metrics collection
* Grafana dashboards
* Alerting for:

  * Elevated error rate
  * High latency
  * Database failures
  * Increased rate-limit violations

---

## Failure modes (DB down / partial outages / retries)

### Transient database failures

Handled using:

* Exponential backoff
* Random jitter
* Limited retry attempts

This improves resilience during temporary failures such as SQLite locks or brief infrastructure interruptions.

### Database unavailable

If retries are exhausted:

* Return HTTP 503
* Log detailed failure information
* Preserve idempotency guarantees

### Partial outages

* Health endpoint remains available
* Application instances can be replaced without data loss
* Retry mechanism reduces cascading failures

---

## 10k RPS design sketch (infra & cost ballpark)

### API Layer

* Multiple Fastify instances
* Stateless application servers
* Load balancer (NGINX / AWS ALB)

### Caching & Coordination

* Redis cluster

  * Rate limiting
  * Cached reads
  * Shared coordination

### Data Layer
* Connection pooling using PgBouncer
* PostgreSQL instead of SQLite
* Connection pooling
* Read replicas for GET traffic
* Proper indexing on:

  * user_id
  * created_at
  * idempotency_key

### Async Processing

* Kafka / RabbitMQ / SQS
* Background consumers for downstream processing

### Estimated Architecture

```text
Client
  |
Load Balancer
  |
+-------------------+
| Fastify Instances |
+-------------------+
        |
      Redis
        |
 PostgreSQL
        |
 Message Queue
```

### Cost Ballpark

Small production deployment:

* 2–4 application instances
* Managed Redis
* Managed PostgreSQL

Approximate monthly cost:

* Cloud infrastructure: $100–300/month
* Higher throughput environments scale horizontally based on traffic requirements.

This architecture can comfortably support 10k+ RPS with horizontal scaling, Redis-backed coordination, database indexing, and asynchronous processing.
