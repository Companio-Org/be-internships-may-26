# Scale Plan

## Data model/indexes

Current schema:

* `signals(id PRIMARY KEY)`
* `user_id`
* `type`
* `payload`
* `idempotency_key UNIQUE`
* `created_at`

Indexes:

```sql
CREATE UNIQUE INDEX idx_idempotency_key
ON signals(idempotency_key);

CREATE INDEX idx_user_created
ON signals(user_id, created_at);
```

The unique idempotency index guarantees that duplicate requests cannot create duplicate records, even under concurrent requests.

The `(user_id, created_at)` index supports efficient retrieval of recent signals for a user.

For larger deployments, partitioning by user hash or creation date can reduce index size and improve query performance.

---

## Idempotency across instances

Idempotency must not rely on application memory.

The source of truth is the database unique constraint:

```sql
idempotency_key TEXT UNIQUE
```

Request flow:

1. Client sends `Idempotency-Key`.
2. Service attempts database insert.
3. If insert succeeds, return created resource.
4. If unique constraint violation occurs, fetch existing row by idempotency key and return it.

Benefits:

* Safe under concurrent requests.
* Safe across process restarts.
* Safe across multiple application instances.
* Eliminates check-then-insert race conditions.

---

## Rate limiting across instances

The current implementation uses an in-memory counter and is suitable only for a single instance.

For production:

* Use Redis.
* Key format:

```text
rate_limit:{userId}
```

* Use atomic Redis operations:

```text
INCR
EXPIRE 60
```

Request flow:

1. Increment user counter atomically.
2. If count exceeds limit, return HTTP 429.
3. Otherwise allow request.

Advantages:

* Shared across all instances.
* Atomic under concurrency.
* Survives high request bursts.
* Supports horizontal scaling.

---

## Observability (logs/metrics/alerts)

Logs:

* Request ID
* User ID
* Response status
* Latency
* Idempotency key
* Database failures
* Retry attempts

Metrics:

* Requests per second
* P95 latency
* P99 latency
* Error rate
* Rate-limited requests
* Database retry count
* Database connection pool utilization

Alerts:

* Error rate > 5%
* P95 latency > 500ms
* Database unavailable
* Redis unavailable
* Retry rate exceeds threshold
* CPU > 80%
* Memory > 80%

Suggested tooling:

* Prometheus
* Grafana
* OpenTelemetry
* Loki or ELK stack

---

## Failure modes (DB down / partial outages / retries)

Database failures are handled using exponential backoff with jitter.

Example retry schedule:

```text
50ms
100ms
200ms
```

with random jitter added to avoid retry storms.

Scenarios:

### Temporary DB failure

* Retry operation automatically.
* Return success if retry succeeds.

### Database unavailable

* Return HTTP 503.
* Log failure.
* Trigger alert.

### Duplicate request during retry

Protected by:

```sql
UNIQUE(idempotency_key)
```

Even if a retry occurs, duplicate records cannot be created.

### Partial service outage

Load balancer removes unhealthy instances using health checks.

---

## 10k RPS design sketch (infra & cost ballpark)

Architecture:

```text
Client
  |
Load Balancer
  |
+----------------------+
| Fastify Instance x N |
+----------------------+
  |
Redis Cluster
  |
Primary Database
  |
Read Replicas
```

Components:

* Load balancer (ALB/Nginx)
* 10-20 Fastify instances
* Redis cluster for rate limiting
* PostgreSQL primary database
* Read replicas for GET traffic
* Queue system (Kafka/RabbitMQ/SQS) for asynchronous workloads

Performance optimizations:

* Connection pooling
* Prepared statements
* Compression
* Horizontal autoscaling
* Redis caching

Estimated cloud cost:

Small production environment:

* Redis: $50-$150/month
* Database: $150-$300/month
* Compute: $300-$800/month
* Monitoring: $50-$150/month

Approximate total:

```text
$500-$1500/month
```

depending on traffic profile and availability requirements.
