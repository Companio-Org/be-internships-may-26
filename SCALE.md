# Scale Plan (10k RPS)

## Data model/indexes

- **Current SQLite Schema**: Indexes are set up on `idempotency_key` (UNIQUE) and `(user_id, created_at)`.
- **Scaling to 10k RPS**: SQLite is single-write-only. We must migrate to a distributed SQL database like **PostgreSQL (e.g., Amazon Aurora)** or CockroachDB:
  - **Partitioning**: Partition the `signals` table by hash of `user_id` to distribute write load across shards.
  - **Indexes**: Retain composite index on `(user_id, created_at DESC)` for rapid fetch queries, and a unique index on `idempotency_key`.

## Idempotency across instances

- **DB-level Constraint**: Rely on a unique constraint index on `idempotency_key`. Use `INSERT ... ON CONFLICT (idempotency_key) DO UPDATE` (or select existing row) to prevent race conditions during concurrent write operations.
- **Fast-Path Cache (Redis)**: Store recent idempotency keys (e.g., last 24-48 hours) in a distributed Redis cluster.
  - Check Redis first: `GET idem:<key>`. If cached, return immediately.
  - If not cached, attempt atomic database insert. On success, store the result in Redis with a TTL.

## Rate limiting across instances

- **Distributed Redis Store**: Naive in-memory rate limiting is instance-local. For multi-instance, we use **Redis** (running with replica nodes for high availability).
- **Algorithm (Sliding Window Log)**: Use a Redis Sorted Set (ZSET) for each user.
  - Run atomic Lua script:
    1. Remove items older than `now - 60s` (`ZREMRANGEBYSCORE`).
    2. Get current request count (`ZCARD`).
    3. If count < limit, add current request timestamp (`ZADD`) and return `ok`.
    4. Set set expiration to `60s` to prevent memory leaks.
  - This ensures sub-millisecond check latency and strict concurrency-safety.

## Observability (logs/metrics/alerts)

- **Logs**: Standardize on structured JSON logging (using `pino` or `winston`). Route logs to an aggregator (e.g., Datadog, ELK stack).
- **Metrics (Prometheus & Grafana)**:
  - Track **RED method**: Request rate, HTTP error rate (429s, 5xxs), and Duration/Latency percentiles (p50, p95, p99).
  - Track DB connection pool utilization, query durations, and Redis hit/miss rates.
- **Alerts (PagerDuty)**: Trigger alerts on:
  - Spike in 5xx error rate (>1% over 5 mins).
  - High database CPU/memory utilization (>85%).
  - Redis connection drops or rate-limit failures.

## Failure modes (DB down / partial outages / retries)

- **Transient Failures**: Implement exponential backoff with random jitter (e.g., Full Jitter) to prevent retry storms (thundering herd problem).
- **Circuit Breaker**: Integrate a circuit breaker (e.g., `opossum` library) for the database. If DB error rate spikes, immediately fail-fast (return 503/fallback) to prevent connection pool exhaustion.
- **Asynchronous Ingestion (DB Down)**: If the database is completely down:
  - The API layer can accept signals, publish them to a highly-available message queue (like AWS SQS or Kafka), and return `202 Accepted`.
  - Background workers pull from the queue and write to the database once it recovers, ensuring zero data loss.

## 10k RPS design sketch (infra & cost ballpark)

- **Infrastructure Setup**:
  - **Load Balancer**: Cloudflare (for DDoS protection, SSL termination) -> AWS ALB.
  - **API Service**: ECS Fargate or EKS running Node.js. With single-process Node handling ~1k RPS, we provision ~15-20 containers, autoscaling on CPU/Memory.
  - **Caching/Rate Limit**: Amazon ElastiCache for Redis (cluster mode with 3 shards).
  - **Database**: Amazon Aurora PostgreSQL (Serverless v2 or provisioned `db.r6g.4xlarge` + 1 read replica).
- **Monthly Cost Ballpark**:
  - Compute (ECS/EKS): 20 containers ~ $800/mo
  - Database (Aurora multi-AZ + Replica): ~ $1,500/mo
  - Redis (ElastiCache): ~ $400/mo
  - ALB & Cloudflare/Data Transfer: ~ $600/mo
  - **Total Est. Cost**: **~$3,300/mo**
