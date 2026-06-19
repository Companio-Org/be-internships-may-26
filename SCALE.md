# Scaling to 10,000 Requests Per Second

## Current Limitations

The current implementation is designed for simplicity and correctness rather than large-scale traffic. A few components would become bottlenecks if the service needed to handle around 10,000 requests per second.

- SQLite allows only a single writer at a time, which would significantly limit write throughput under heavy load.
- The rate limiter currently stores state in memory, meaning limits are lost on server restart and are not shared across multiple application instances.
- Every request interacts directly with the database, which increases latency and puts additional load on the database layer.
- When database failures occur, retry logic can create additional pressure on the system if many requests are retrying simultaneously.

---

## Database Improvements

To support higher traffic volumes, I would replace SQLite with PostgreSQL and use pgBouncer for efficient connection pooling.

The following indexes would be added:

```sql
CREATE INDEX idx_signals_userId_createdAt
ON signals (userId, createdAt DESC);

CREATE INDEX idx_idempotency_keys_created
ON idempotency_keys (created_at);
```

These indexes would improve query performance when fetching signals by user and managing idempotency records.

If the signals table grows to hundreds of millions of rows, I would partition the table by date (for example, monthly partitions) to keep queries and maintenance operations efficient.

---

## Caching and Shared State

Redis would be introduced as a shared cache and coordination layer.

### Idempotency

Processed idempotency keys can be stored in Redis using atomic operations. This ensures that if multiple requests with the same idempotency key arrive at the same time, only one request is allowed to create a signal.

### Rate Limiting

Instead of maintaining counters in memory, rate limit counters would be stored in Redis. This allows all application instances to share the same rate limiting state and enforce limits consistently across the entire system.

---

## Horizontal Scaling

The API service would be deployed as multiple stateless instances behind a load balancer.

Since application state is stored in shared services such as Redis and PostgreSQL, any instance can handle any request. This allows the service to scale horizontally by simply adding more servers or containers.

For local environments, PM2 cluster mode can be used. In production, Kubernetes with Horizontal Pod Autoscaling (HPA) can automatically increase or decrease the number of instances based on traffic and resource usage.

---

## Queue-Based Processing

For very high write volumes, I would separate request ingestion from database writes.

Instead of writing directly to the database, the API would:

1. Validate the request.
2. Push the message to a queue.
3. Return a response immediately.

Background workers would then process queued messages and write them to PostgreSQL.

Benefits of this approach:

- Lower API response times.
- Better resilience during database failures.
- Independent scaling of API servers and workers.
- Reduced pressure on the database during traffic spikes.

For smaller deployments, BullMQ would be sufficient. For larger systems and multi-consumer architectures, Kafka would be a better choice.

---

## Monitoring and Observability

To ensure reliability at scale, monitoring would be added using Prometheus and Grafana.

Important metrics to track include:

- API response latency (p95 and p99)
- Request throughput
- Rate limit violations
- Idempotency cache hit rate
- Database retry counts
- Connection pool utilization
- Overall error rate

These metrics help identify bottlenecks, detect abuse, and troubleshoot production issues quickly.

---

## Indexes

The following indexes are needed on the Postgres signals table:

- `signals(userId)` — speeds up filtering by userId in GET /v1/signals
- `signals(createdAt DESC)` — speeds up the ORDER BY on recent signals
- `idempotency_keys(key)` — already covered by the primary key
- Composite `signals(userId, createdAt DESC)` — preferred over separate indexes since the common query filters on userId and orders by createdAt together

## Idempotency Key Expiry

The idempotency_keys table grows unboundedly at scale. Each request with an idempotency key inserts a row that is never cleaned up.

- A TTL of 24 hours is sufficient for most retry windows — clients rarely retry beyond that
- In Redis: set EXPIRE on each key at write time (already shown in the caching section)
- In Postgres: a periodic cleanup job (pg_cron or a cron job) deleting rows older than 24h
- Add a created_at index on idempotency_keys to make the cleanup query efficient

## Summary

To scale this service to 10,000 requests per second, I would move from SQLite to PostgreSQL, use Redis for shared rate limiting and idempotency management, run multiple stateless API instances behind a load balancer, introduce queue-based processing for write operations, and add comprehensive monitoring.

This architecture improves throughput, reliability, fault tolerance, and scalability while maintaining correctness under high concurrency.