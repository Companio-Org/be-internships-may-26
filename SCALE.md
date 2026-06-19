# Scale Plan for 10k RPS

## Overview
This document outlines the strategy to scale the Signals service from handling a few requests per minute to 10,000 requests per second (36M requests/hour).

---

## 1. Data Model & Indexes

### Current Schema Optimization
- **signals table**: Indexed on `(user_id, created_at)` for efficient time-range queries
- **rate_limits table**: Indexed on `user_id` for O(1) rate limit lookups
- **idempotency_key**: UNIQUE constraint enforces atomic idempotency
- **created_at**: Partitionable timestamp for historical data management

### Scaling Considerations
- Partition signals by date/week to enable efficient archival and sharding
- Use separate read replicas for GET requests
- Implement TTL-based cleanup for rate_limits table (older than 1 minute)

### Index Strategy for 10k RPS
```sql
CREATE INDEX idx_signals_created_desc ON signals(created_at DESC, user_id);
CREATE INDEX idx_rate_limits_cleanup ON rate_limits(window_start) WHERE window_start < NOW() - 120000;
ANALYZE TABLE signals, rate_limits;  -- Collect statistics for query optimizer
```

---

## 2. Idempotency Across Instances

### Current Implementation
- Database-backed UNIQUE constraint on `idempotency_key`
- Transaction-level atomicity ensures no duplicates
- Concurrent requests with same key race to insert; first wins

### Multi-Instance Safety
1. **Database as Single Source of Truth**: All instances query same DB for idempotency
2. **Atomic INSERT OR IGNORE**: Uses SQLITE_BUSY retries with exponential backoff
3. **Distributed Coordination**: DB transactions prevent race conditions
   - Instance A tries INSERT → succeeds → returns new signal
   - Instance B tries INSERT (same key) → fails UNIQUE constraint → retries
   - Instance B retrieves existing signal by key → returns same ID

### Fault Tolerance
- If primary DB fails, failover to replica (read-only for retrievals)
- Retries with jitter prevent thundering herd
- Idempotency key storage survives restarts

### Future Enhancement: Idempotency Store
- Dedicated Redis/Memcached cluster for fast idempotency lookups
- TTL of 24 hours per API convention
- Fallback to DB if cache miss
- Reduces DB queries by 40-60%

---

## 3. Rate Limiting Across Instances

### Current Implementation
- Per-user rate limit counters stored in `rate_limits` table
- Database transactions ensure atomicity
- 1-minute sliding window per user

### Multi-Instance Atomicity
```
Instance A: SELECT request_count FROM rate_limits WHERE user_id = 'u1'
            → result: 4 (out of 5 limit)
            → UPDATE request_count = 5
            → request allowed

Instance B (concurrent): SELECT request_count FROM rate_limits WHERE user_id = 'u1'
                        → result: 5 (updated by A's transaction)
                        → COMPARE: 5 >= limit (5)
                        → 429 Too Many Requests
```

### Scaling to 10k RPS
1. **Lock-Free Rate Limiting** (Redis-based)
   - Use Redis atomic INCR/EXPIRE for per-user counters
   - Sub-millisecond lookup time vs ~10ms DB round-trip
   - Cluster mode for horizontal scaling: 100+ redis nodes handling 1M ops/sec each

2. **Hybrid Approach** (Recommended)
   - L1 Cache: In-memory per-instance cache (thread-safe Map with 5-min TTL)
   - L2 Cache: Redis cluster for cross-instance sync
   - L3: DB for persistence/audit
   - Cache invalidation on window boundary (every 60s)

3. **Burst Handling**
   - Token bucket algorithm with refill rate = LIMIT/60
   - Allow burst up to 2x limit for first request in window
   - Graceful degradation: local counters if Redis unavailable

---

## 4. Observability (Logs/Metrics/Alerts)

### Metrics to Collect
```
- request_rate (ops/sec per endpoint)
- p50/p95/p99 latency per endpoint
- rate_limit_hit_rate (% requests rate-limited)
- idempotency_duplicate_rate (% duplicate keys)
- db_error_rate (% failed DB operations)
- cache_hit_ratio (for rate limit cache)
- active_user_count (unique user_ids last 5min)
```

### Logging Strategy
- Structured JSON logs with correlation IDs
- Log sampling at 1% for high-volume endpoints (healthz)
- Full logging for signals POST/GET (business critical)
- Error context: userId, idemKey, attempt #, backoff ms

### Alerting Thresholds
| Metric | Threshold | Action |
|--------|-----------|--------|
| Error Rate | >5% | Page on-call |
| P99 Latency | >500ms | Scale up, investigate slowness |
| DB Unavailable | >10s consecutive | Failover, circuit break |
| Cache Hit Ratio | <80% | Increase cache TTL / size |

### Tools
- Prometheus + Grafana for metrics
- ELK (Elasticsearch/Logstash/Kibana) for logs
- PagerDuty/Opsgenie for on-call alerts

---

## 5. Failure Modes & Recovery

### Transient DB Failures (SQLITE_BUSY, I/O errors)
**Current Handling**: Exponential backoff with jitter
```
Attempt 1: Wait 10-11ms → retry
Attempt 2: Wait 20-22ms → retry
Attempt 3: Wait 40-44ms → retry
Max: 1000ms total backoff
```
**Scale**: At 10k RPS with 3% failure rate = 300 failed ops → retry smoothly within 100ms

### Partial Outages
- **DB Read-Only**: GET signals succeeds, POST returns 503 (graceful)
- **DB Replica Lag**: Eventual consistency for GET (1-5s acceptable)
- **Cache Outage**: Fallback to DB, higher latency but correct

### Full DB Outage
- Circuit breaker pattern: After 5 consecutive errors in 10s, fail-open (cache-only mode)
- Return HTTP 202 "Accepted" with idemKey for eventual consistency
- Queue failed writes locally (in-memory bounded queue, max 10k items)
- Replay when DB recovers

### Instance Failures
- Load balancer removes failed instance (health check: /healthz every 5s)
- Requests rerouted to healthy instances
- Idempotency key persisted in DB survives restart
- Rate limit counters reset (acceptable: brief spike allowed)

---

## 6. Infrastructure & Cost for 10k RPS

### Compute
```
Request Processing: 10,000 req/s × avg 50ms = 500 concurrent requests
  → 16 CPU cores @ 100 reqs/core/s = 64 instances minimum
  → Use Node.js cluster module: 1 process per CPU core
  → Total: 2x redundancy + 1x burst = 192 processes on 24 instances
  → Instance size: AWS t3.2xlarge (8 vCPU, 32 GB RAM) × 24 = $5.8k/month

Rate Limit Cache (Redis):
  → 1M active users × 128 bytes/entry = 128 MB
  → Redis cluster: 3 nodes (high availability)
  → AWS ElastiCache r6g.xlarge × 3 = $1.5k/month

Database (SQLite → PostgreSQL at scale):
  → Single PostgreSQL RDS instance: db.r5.2xlarge (8 vCPU, 64 GB RAM)
  → Write throughput: ~10k inserts/sec requires SSD with write buffering
  → Multi-AZ (2 instances): $3k/month
  → Connection pooling (PgBouncer): $200/month

Queuing (for eventual consistency fallback):
  → RabbitMQ/Kafka for write queue during outages
  → AWS MQ: $1.5k/month
```

### Total Monthly Cost: ~$12k/month (bare minimum viable)

### Network
```
Bandwidth: 10k req/s × avg 500 bytes request = 5 GB/s
  → CDN only for caching (not applicable here)
  → Use AWS PrivateLink for DB/cache (no data transfer charges)
```

### Monitoring
- CloudWatch/Datadog agent on all 24 instances: $500/month
- Log aggregation (Splunk/ELK): $800/month

---

## 7. Deployment Strategy

### Blue-Green Rollout for 10k RPS
1. Stage new version on 25% of fleet (6 instances)
2. Monitor error rates for 5 minutes
3. If stable, expand to 50%, then 100%
4. Keep previous version ready for 5-minute rollback

### Database Migrations
- Schema changes tested on replica first
- Rolling migration: Enable new indexes during off-peak
- Data backfill in background jobs (non-blocking)

### Load Testing Before Scaling
```bash
# Simulate 10k RPS with autocannon
npm run bench -- -c 200 -d 30 -r 10000

# Monitor:
- Instance CPU/Memory
- DB connection pool exhaustion
- Cache hit ratio
- Error rates
```

---

## Summary Table

| Layer | Component | 10k RPS Solution |
|-------|-----------|-----------------|
| **API** | Fastify instances | 24× t3.2xlarge, cluster mode |
| **Rate Limit** | Redis cluster | 3 nodes, 100M ops/sec capacity |
| **Idempotency** | PostgreSQL | RDS r5.2xlarge, replicated |
| **Cache** | In-memory L1 | Per-instance LRU, 100MB |
| **Failover** | Circuit breaker | Exponential backoff, cache-only mode |
| **Observability** | Metrics/Logs | Prometheus, ELK, PagerDuty |
| **Monthly Cost** | | ~$12k (compute + DB + cache) |

---

## Next Steps

1. **Phase 1 (1k RPS)**: Current single-node setup sufficient
2. **Phase 2 (5k RPS)**: Add Redis cache + load balancer, 4-6 instances
3. **Phase 3 (10k RPS)**: PostgreSQL cluster + Redis HA + 24 instances
4. **Phase 4 (100k RPS)**: Shard by user_id, separate regional clusters
