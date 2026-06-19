# Scale Plan (10k RPS Architecture)

A blueprint to scale the signals ingestion service from a single SQLite node to a globally distributed, high-concurrency architecture handling 10,000 Requests Per Second (RPS).

## Data Model & Indexes
- **Primary Database:** Move from SQLite to a clustered relational database (e.g., PostgreSQL with TimescaleDB extension for time-series signal data).
- **Table Partitioning:** Partition the `signals` table by `created_at` in weekly/monthly ranges to keep indexes hot in memory.
- **Indexes:**
  - `idx_user_created ON signals(user_id, created_at DESC)`: Speeds up historical queries (`GET /v1/signals`).
  - `uniq_idem_key ON signals(idempotency_key) WHERE idempotency_key IS NOT NULL`: A partial unique index that avoids inflating index storage with null values.
- **Connection Pooling:** Use PgBouncer in transaction mode to pool connections and keep database connection overhead low.

## Idempotency Across Instances
- **Fast-Path Cache:** Store `Idempotency-Key` mapping to signal responses in **Redis** with a 24-48 hour Time-To-Live (TTL).
- **Atomic Double-Check:**
  1. A request checks Redis first using `GET idem_key`. If exists, returns response instantly.
  2. If not in Redis, attempts atomic write using Redis `SET idem_key "IN_FLIGHT" NX PX 5000` (inserts only if not exists with a 5s lock).
  3. If acquisition fails, wait/poll or return retry status.
  4. If acquisition succeeds, the worker inserts into PostgreSQL. Upon success, updates `idem_key` value in Redis to the resulting payload and commits.
  5. Fallback: PostgreSQL unique constraint `uniq_idem_key` catches any race condition.

## Rate Limiting Across Instances
- **Distributed Rate Limiter:** Replace SQLite rate-limiting table with a multi-instance Redis cluster.
- **Algorithm:** Use **Generic Cell Rate Algorithm (GCRA)** via Redis modules, or a **Sliding Window Counter** using Redis sorted sets (`ZADD` / `ZREMRANGEBYSCORE`).
- **Atomic Operations:** Implement sliding window increment via Redis Lua scripts to execute checking and counter updates atomically:
  ```lua
  local key = KEYS[1]
  local now = tonumber(ARGV[1])
  local window = tonumber(ARGV[2])
  local limit = tonumber(ARGV[3])
  local clear_before = now - window
  redis.call('ZREMRANGEBYSCORE', key, 0, clear_before)
  local count = redis.call('ZCARD', key)
  if count < limit then
      redis.call('ZADD', key, now, now)
      redis.call('EXPIRE', key, window / 1000)
      return {1, limit - count - 1}
  else
      return {0, 0}
  end
  ```
- **Performance:** Redis easily handles 100k+ operations per second with single-digit millisecond latency.

## Observability (Logs, Metrics, Alerts)
- **APM & Distributed Tracing:** Instrument with OpenTelemetry (OTel) to trace requests through API gateways, app instances, and databases (Jaeger/Datadog).
- **Metrics Collection:** Export metrics via Prometheus and visualize on Grafana:
  - Request Rates (RPS) and Status Codes (200s, 429s, 500s).
  - DB latency, pool utilization, and transaction queue depth.
  - Rate limiting bucket hot-spots.
- **Structured Logging:** Write structured JSON logs to `stdout`. Aggregated in Grafana Loki or Elasticsearch.
- **Alerting:** Set up PagerDuty alerts on:
  - 5xx error rate > 0.05% for 1 minute.
  - P95 response latency > 100ms.
  - Redis memory limit approaching 80%.

## Failure Modes & Resilience
- **Database Down / Outages:** Use a message queue (e.g., Kafka or RabbitMQ) for the write path. The HTTP server quickly validates and publishes to the queue, and background workers consume and insert signals.
- **Circuit Breaker Pattern:** Implement circuit breakers (e.g., using opossum) for SQLite/PostgreSQL connections to fail fast rather than exhausting pool sockets.
- **Client Retries:** Clients should retry on `503` or `429` statuses using exponential backoff with full jitter to avoid herd/thundering-herd problems.

## 10k RPS Design Sketch (Infra & Cost Ballpark)
- **Infrastructure:**
  - **Load Balancer (AWS ALB):** Distributes incoming traffic.
  - **API Gateway (Kong / AWS API Gateway):** Handles auth, TLS termination, and rate-limit checks.
  - **App Instances (AWS ECS / EKS):** ~20 stateless instances running on Fargate (`c6g.xlarge` - 4 vCPU, 8GB RAM), auto-scaled based on CPU utilization.
  - **Caching (AWS ElastiCache Redis Cluster):** 3-node shard (`cache.m6g.xlarge`) with replication for high availability.
  - **Database (AWS RDS PostgreSQL Aurora Serverless v2):** Multi-AZ deployment with reader endpoints.
- **Cost Estimate (Monthly):**
  - Load Balancer: ~$150
  - API Gateway / Kong: ~$200
  - App Nodes (ECS/Fargate): ~$1,200 (20 instances)
  - Redis Cluster: ~$450
  - Aurora PostgreSQL: ~$1,500
  - Logging/Monitoring (Datadog/Grafana Cloud): ~$800
  - **Total Ballpark Cost:** ~$4,300 / month
