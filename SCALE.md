# Scale Plan for 10k RPS

## Data model/indexes:
- **Primary table**: `signals` with INTEGER PRIMARY KEY (auto-increment) for fast inserts
- **Indexes**:
  - `idx_user_created` on `(user_id, created_at)` for efficient query filtering and sorting
  - UNIQUE constraint on `idempotency_key` for atomic duplicate prevention
  - Consider partitioning by `created_at` (monthly/quarterly) for long-term data growth
- **Connection pooling**: Use `better-sqlite3` pool or migrate to PostgreSQL with pgbouncer (connection pooling layer)
- **Write optimization**: Batch writes where possible, use WAL mode for SQLite

## Idempotency across instances:
- **DB-level unique constraint** on `idempotency_key` column ensures atomicity
- **Race condition handling**: On SQLITE_CONSTRAINT error, immediately query by idempotency key and return existing resource
- **Shared state**: All instances rely on DB as source of truth (no local cache for idempotency)
- **TTL**: Implement cleanup job to remove idempotency keys older than 24-48 hours to prevent unbounded growth
- **Alternative at scale**: Use Redis with `SET NX EX` for distributed idempotency cache (TTL 24h), with DB as fallback

## Rate limiting across instances:
- **Current**: In-memory buckets (single instance only, races on concurrent requests)
- **Multi-instance solution**: 
  - **Redis-based sliding window**: Store timestamps in Redis sorted set per userId, use `ZREMRANGEBYSCORE` to remove old entries, `ZADD` for new requests, `ZCARD` to check count
  - **Token bucket alternative**: Redis with atomic INCR/EXPIRE operations
  - **Fallback**: If Redis unavailable, allow requests (fail-open) or use local rate limit as best-effort
- **Cost/Performance**: Redis ~$50-100/mo for 10k RPS, sub-millisecond latency

## Observability (logs/metrics/alerts):
- **Metrics** (Prometheus/DataDog):
  - Request rate (RPS) per endpoint, per userId
  - Rate limit hit rate (429 responses)
  - Idempotency cache hit rate
  - DB query latency (p50, p95, p99)
  - Error rates (503, 500 by type)
  - Connection pool saturation
- **Logs** (structured JSON):
  - All 429, 503, 500 responses with context
  - DB retry attempts and failures
  - Slow queries (>100ms)
- **Alerts**:
  - Error rate >1% for 5 min
  - p99 latency >500ms
  - DB connection pool exhaustion
  - Rate limit Redis unavailable

## Failure modes (DB down / partial outages / retries):
- **Transient failures**: Exponential backoff with jitter (50ms, 100ms, 200ms), max 3 retries
- **Circuit breaker**: After 10 consecutive failures, open circuit for 30s, return 503 immediately
- **DB down**: 
  - Read queries: Return cached data if available, else 503
  - Write queries: Queue to message broker (SQS/RabbitMQ) for later processing, return 202 Accepted
- **Partial outage**: Health check endpoint monitors DB connectivity, load balancer removes unhealthy instances
- **Idempotency guarantee**: Never create duplicates on retry (DB constraint + check-after-constraint-error pattern)

## 10k RPS design sketch (infra & cost ballpark):
**Architecture**:
- **Load Balancer**: AWS ALB or Cloudflare ($20-50/mo)
- **API Instances**: 4-6 instances @ 2 vCPU, 4GB RAM (Fargate/ECS or K8s pods) → ~$150-250/mo
- **Database**: 
  - PostgreSQL RDS (db.r5.xlarge: 4 vCPU, 32GB) with read replicas → ~$300-400/mo
  - Alternative: Aurora Serverless v2 for auto-scaling → $200-500/mo depending on usage
- **Cache/Rate Limit**: Redis ElastiCache (cache.r5.large: 2 vCPU, 13GB) → $100-150/mo
- **Message Queue** (for write buffering during outages): SQS/EventBridge → $10-30/mo
- **Observability**: DataDog/Prometheus + Grafana → $100-200/mo

**Total**: ~$900-1300/mo for 10k sustained RPS with HA

**Scaling triggers**:
- CPU >70% for 5 min → add instance
- DB connections >80% → add read replica or scale up
- Redis memory >80% → scale up or add cluster

**Load distribution**:
- 10k RPS = ~600k requests/min
- Per instance: ~2k RPS (well within Node.js/Fastify capability)
- DB: ~10k writes/sec (PostgreSQL can handle 15k+ writes/sec with proper tuning)
- Redis: ~100k ops/sec (easily handles rate limit checks)

**Bottleneck mitigation**:
- Write-heavy: Use write-ahead log, batch commits, async replication
- Read-heavy: Add read replicas (2-3), cache GET responses in Redis (TTL 5-10s)
- Hot users: Shard rate limit by userId hash to distribute Redis load
