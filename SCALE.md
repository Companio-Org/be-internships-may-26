# Scale Plan (10k RPS Architecture Blueprint)

Handling 10,000 requests per second (RPS) requires transitioning from a single-process, in-memory/SQLite model to a highly available, horizontally scaled, and distributed cloud architecture. Below is the production-grade scaling blueprint.

---

## 1. Data Model & Indexes

- **Database Selection**: Migrate from SQLite to **Amazon Aurora PostgreSQL (Serverless v2)** or **DynamoDB**. PostgreSQL is preferred for relational workloads requiring high ACID compliance, whereas DynamoDB is ideal for pure key-value signal writes.
- **Indexing Strategy**:
  - Keep `idempotency_key` as a `UNIQUE` index.
  - Implement a composite index on `(user_id, created_at DESC)` to optimize pagination and list querying (`GET /v1/signals`).
- **Partitioning & Sharding**: Partition the `signals` table by hash of `user_id` or range partition by time (e.g., monthly tables) to ensure index sizes remain in-memory and queries remain sub-millisecond as data grows.
- **Connection Pooling**: Use **PgBouncer** or RDS Proxy to handle high concurrent database connections without exhausting database resources (avoiding the 1-connection-per-client bottleneck).

---

## 2. Idempotency Across Instances

- **Distributed Cache Layer**: Use a **Redis Cluster** to store idempotency key results for low latency (<2ms).
- **Double-Checked Lock Pattern**:
  1. Check Redis for the `Idempotency-Key`. If exists, return cached response.
  2. If not in Redis, acquire a distributed lock in Redis (using Redlock or `SET NX PX`) for that idempotency key.
  3. Insert the record into PostgreSQL using an atomic `INSERT INTO signals (...) ON CONFLICT (idempotency_key) DO NOTHING RETURNING *` statement.
  4. Store the response payload in Redis with an appropriate TTL (e.g., 24 to 72 hours) and release the lock.
- This hybrid pattern guarantees absolute correctness (DB level unique constraints) and high throughput (Redis read caching).

---

## 3. Rate Limiting Across Instances

- **Distributed Token Bucket / Sliding Window**: Local in-memory rate limiting fails across horizontal instances. We implement **Redis-based Sliding Window Rate Limiting** using atomic Lua scripts.
- **Lua Script Design**:
  - Store requests as a sorted set (`ZSET`) in Redis for each user.
  - Use `ZREMRANGEBYSCORE` to remove elements older than `now - 60000`.
  - Use `ZCARD` to get the current request count.
  - If count < `RATE_LIMIT_PER_MIN`, add the current request timestamp using `ZADD` and set an expiration on the key.
  - Return `{ ok, remaining, resetMs }`.
- **Atomicity**: Executing the sliding window logic inside a Redis Lua script ensures the check-and-consume steps are fully atomic across all concurrent requests, with zero race conditions.

---

## 4. Observability (Logs, Metrics, Alerts)

- **Structured JSON Logging**: Continue using Fastify's native **Pino logger** in production, forwarding JSON logs to Datadog or AWS CloudWatch via a log router (e.g., FluentBit).
- **APM & Distributed Tracing**: Integrate OpenTelemetry to trace requests across load balancers, ECS containers, Redis, and PostgreSQL.
- **Prometheus Metrics**:
  - **HTTP Metrics**: RPS, response times (p50, p95, p99), and error rate (5xx, 429).
  - **Application Metrics**: Rate limit blocks, idempotency hits, DB retry/backoff count, and Redis connection pool saturation.
- **Alerting Thresholds**:
  - Trigger PagerDuty/Slack alerts if HTTP 5xx errors exceed 0.1% for 2 minutes.
  - Alert on high DB CPU usage (>80%) or Redis CPU usage (>70%).

---

## 5. Failure Modes (DB Down, Partial Outages, Retries)

- **Decoupled Asynchronous Ingestion (Queues)**:
  - For write-heavy `POST /v1/signals`, place an **AWS SQS** queue or **Apache Kafka** cluster in front of the database.
  - The API immediately validates the schema and rate limits the request, writes to SQS, and returns `202 Accepted` to the client. A background worker pool consumes SQS messages and persists them to the DB.
  - If the database suffers a complete outage, requests are safely held in SQS (up to 14 days) rather than being dropped or failing.
- **Resilient Retry & Circuit Breaker**:
  - Use the **Opossum** circuit breaker library on DB calls. If PostgreSQL query failure rates exceed 50%, trip the breaker to fast-fail subsequent requests, protecting the DB from cascading failure.
  - Maintain exponential backoff retries with randomized jitter on transient database connections.

---

## 6. 10k RPS Design Sketch & Cost Ballpark

### Infrastructure Architecture Topology

```mermaid
graph TD
    Client[Client Requests] --> ALB[AWS Application Load Balancer]
    ALB --> ECS[ECS Fargate Autoscale Task Pool - Node.js App]
    ECS --> Redis[(Amazon ElastiCache Redis Cluster - Multi-AZ)]
    ECS --> RDS[(Amazon Aurora PostgreSQL - Writer + Reader)]
    ECS --> SQS[AWS SQS Queue - For Async Persistence]
```

### Estimated Cost Ballpark (Monthly)

To support a sustained 10k RPS workload with high availability:

| Service Component            | Configuration Details                                      | Monthly Cost (Est.)  |
| :--------------------------- | :--------------------------------------------------------- | :------------------- |
| **AWS ALB**                  | 1 ALB handling 10k RPS (LCUs)                              | $450                 |
| **ECS Fargate Tasks**        | 30-50 Tasks (e.g., 2 vCPU, 4GB RAM) with auto-scaling      | $2,200               |
| **Amazon ElastiCache Redis** | Cluster of 3x `cache.m6g.xlarge` instances (Multi-AZ)      | $1,100               |
| **Amazon Aurora PostgreSQL** | Serverless v2 (scaling up to 32 ACUs, Multi-AZ)            | $3,500               |
| **AWS SQS / Data Transfer**  | 26 billion monthly requests + cross-AZ transfer            | $1,800               |
| **Datadog / Observability**  | p99 monitoring, logs, metrics ingestion                    | $1,200               |
| **Total Estimated Cost**     | **Fully resilient, high-availability multi-AZ deployment** | **~$10,250 / month** |
