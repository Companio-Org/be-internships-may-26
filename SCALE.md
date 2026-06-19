# Scale Plan (10k RPS)

## Data model/indexes:

- **Database**: Migrate from SQLite to a highly-available clustered SQL database (e.g., Amazon Aurora PostgreSQL) or a NoSQL database (e.g., DynamoDB) partitioned by `user_id`.
- **Indexes**:
  - Unique index/constraint on `idempotency_key` to guarantee database-level atomicity.
  - Composite index on `(user_id, created_at DESC)` to allow rapid fetching of signals for a user without performing full-table scans.
- **Write Optimization**: Enable WAL (Write-Ahead Logging) and set up optimal connection pooling (e.g., PgBouncer for PostgreSQL) to handle a high volume of concurrent connections.

## Idempotency across instances:

- **Redis Cache Layer**: To avoid hitting the DB for duplicate requests, store active idempotency keys in a distributed Redis cluster with a Time-To-Live (TTL) of 24–48 hours.
- **Atomic Execution Flow**:
  1. Check Redis for `idempotency_key`. If cached, return the response immediately.
  2. If not cached, acquire a distributed lock on the `idempotency_key` in Redis (using Redlock or simple `SET key value NX PX milliseconds`).
  3. Perform the database insert and release the lock.
  4. Cache the resulting record in Redis and return the response.
- **DB Safety**: Keep the database `UNIQUE` constraint on `idempotency_key` as a final source-of-truth protection against lock failures or race conditions.

## Rate limiting across instances:

- **Distributed Store**: In-memory and local SQLite rate limiting fail across multiple instances. Use a shared, highly available Redis cluster.
- **Sliding Window Algorithm**: Implement rate-limiting using an atomic Redis Lua script (or `redis-cell` token bucket).
- **Execution Flow**:
  - The Lua script is run per request: it uses a sorted set (`ZADD`) of request timestamps per user, prunes old timestamps older than 60 seconds (`ZREMRANGEBYSCORE`), and counts the remaining items (`ZCARD`).
  - If the count is within limits, the timestamp is added, and the request proceeds.
  - This is completely atomic, operates in-memory at sub-millisecond latencies, and avoids database queries.

## Observability (logs/metrics/alerts):

- **Structured Logging**: Use `pino` to write logs in JSON format. Ship them to a centralized log aggregator (Grafana Loki, Datadog, or Elasticsearch).
- **Metrics**: Expose Prometheus metrics (RPS, HTTP request latencies, rate limit exhaustion count, active DB connections).
- **Alerting**: Set up Slack/PagerDuty alerts for:
  - 5xx error rate > 0.5%.
  - Average latency exceeding 100ms.
  - High DB connection pool saturation.

## Failure modes (DB down / partial outages / retries):

- **Write-Behind / Queue-Based Ingestion**: For non-blocking actions, route incoming signals to a message broker (RabbitMQ, AWS SQS, or Apache Kafka) instead of writing directly to the database. The worker instances can then consume from the queue and write to the database at a controlled rate, smoothing spikes and surviving DB outages.
- **Circuit Breakers**: Implement a circuit breaker (e.g., using `opossum` in Node) on database calls. When the DB is down, fail fast with a cached response or an informative error rather than consuming resources waiting for timeouts.
- **Exponential Backoff**: For synchronous DB writes, use exponential backoff with full jitter to retry transient locks (`SQLITE_BUSY` or connection timeout) without causing a thundering herd.

## 10k RPS design sketch (infra & cost ballpark):

- **Architecture**:
  - **Load Balancer**: AWS Application Load Balancer (ALB) to distribute requests.
  - **App Nodes**: 15–20 containers running Node.js/Fastify on AWS ECS Fargate, auto-scaled based on CPU/memory usage.
  - **Cache**: Multi-AZ AWS ElastiCache Redis Cluster (e.g., 2 nodes of `cache.m6g.xlarge` for high performance and replication).
  - **Main Database**: AWS Aurora Serverless v2 PostgreSQL (with a writer node and two reader replicas).
- **Monthly Cost Ballpark (AWS USD)**:
  - ALB: ~$50
  - App Nodes (20 tasks of 1 vCPU, 2GB RAM): ~$400
  - ElastiCache Redis Cluster: ~$350
  - Aurora PostgreSQL (Clustered): ~$1,200
  - CloudWatch, NAT Gateways, Data Transfer, and Logs: ~$500
  - **Total estimated cost**: **~$2,500 / month**.
