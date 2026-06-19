# Scale Plan (fill this)

## Data model/indexes:
- **Primary index**: `idx_user_created` on `(user_id, created_at)` for efficient user signal queries
- **Unique constraint**: `idempotency_key UNIQUE` ensures atomic idempotency at DB level
- **Partitioning strategy**: Time-based partitioning for signals table (monthly) to manage growth
- **Archival**: Move signals older than 90 days to cold storage (S3/object store)
- **Read replicas**: Route GET queries to read replicas, POST to primary

## Idempotency across instances:
- **DB-level enforcement**: `UNIQUE` constraint on `idempotency_key` prevents duplicates atomically
- **Race condition handling**: Catch `SQLITE_CONSTRAINT` errors and return existing resource
- **No check-then-insert**: Direct insert with constraint lets DB handle concurrency
- **Retry safety**: Idempotency keys ensure retries don't create duplicates
- **Key expiry**: Optional cleanup job to purge keys older than 24h to manage growth

## Rate limiting across instances:
- **Current**: In-memory sliding window with request timestamp tracking
- **Multi-instance solution**: 
  - Redis with sorted sets: `ZADD rate:{userId} {timestamp} {requestId}`
  - Atomic operations: `ZREMRANGEBYSCORE` to remove expired + `ZCARD` for count
  - Lua script for atomic check-and-increment
- **Alternative**: Token bucket in Redis with TTL
- **Fallback**: API Gateway rate limiting (AWS/Cloudflare) for burst protection

## Observability (logs/metrics/alerts):
- **Metrics**: Prometheus/StatsD for request rate, latency (p50/p95/p99), error rate, DB query time
- **Logs**: Structured JSON with request ID, user ID, trace context (OpenTelemetry)
- **Alerts**: 
  - Error rate >1% for 5min
  - p95 latency >500ms
  - Rate limit hit ratio >20%
  - DB connection pool saturation >80%
- **Distributed tracing**: Jaeger/DataDog for end-to-end request flows
- **Dashboards**: Grafana with service health, throughput, and error tracking

## Failure modes (DB down / partial outages / retries):
- **Retry logic**: Exponential backoff (50ms, 100ms, 200ms) with jitter, max 3 attempts
- **Circuit breaker**: Stop retrying after 50% error rate, fast-fail for 30s
- **Health checks**: `/healthz` includes DB connectivity check with timeout
- **Graceful degradation**: Queue writes to memory/disk during DB outage, replay on recovery
- **Read fallback**: Serve cached data (Redis) if DB unreachable
- **Transient errors**: Automatic retry for `SQLITE_BUSY`, `SQLITE_LOCKED`

## 10k RPS design sketch (infra & cost ballpark):
### Architecture:
- **Load balancer**: AWS ALB/NLB with health checks (~$20/mo)
- **Application servers**: 5-10 instances (4vCPU, 8GB RAM) behind autoscaling (~$300-600/mo)
- **Database**: 
  - PostgreSQL RDS (or managed SQLite like LiteFS) with 2 read replicas (~$200/mo)
  - Connection pooling (PgBouncer) to handle 10k concurrent connections
- **Cache layer**: Redis cluster (2 nodes, 8GB each) for rate limiting + hot data (~$150/mo)
- **Message queue**: SQS/RabbitMQ for async signal processing (~$50/mo)
- **CDN**: CloudFront for static assets + DDoS protection (~$50/mo)

### Optimizations:
- **Connection pooling**: 50-100 connections per app server, reused across requests
- **Prepared statements**: Pre-compiled queries reduce DB overhead
- **Batch writes**: Group signals into batches of 100, flush every 100ms
- **Horizontal scaling**: Stateless app servers behind load balancer
- **Caching**: Redis for frequently accessed user signals (TTL 5min)
- **Async processing**: Queue non-critical operations (analytics, notifications)

### Capacity math:
- 10k RPS = 600k RPM
- Avg response time target: 50ms (DB: 10ms, app: 40ms)
- Each server handles ~2k RPS (at 50ms latency) = 5 servers minimum
- Add 2x headroom for bursts = 10 servers
- DB: 5k writes/sec + 5k reads/sec on primary, reads distributed to replicas

### Cost estimate:
- Total: ~$800-1000/month for 10k RPS sustained
- Additional costs: monitoring ($50), logs ($100), bandwidth ($100)
- **Cost per million requests**: ~$0.20

### Scaling beyond 10k RPS:
- Shard by `user_id` hash across multiple DB clusters
- Event streaming (Kafka/Kinesis) for real-time processing
- Move to PostgreSQL/CockroachDB for horizontal scaling
- Implement write-behind caching for hot users

