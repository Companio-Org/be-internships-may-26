# Scale Plan

## Data model/indexes:
- Primary key on id
- UNIQUE index on idempotencyKey
- Composite index (userId, createdAt DESC)

## Idempotency across instances:
- Enforced via DB UNIQUE constraint
- No in-memory dependency → works across multiple instances
- Safe under concurrent inserts (atomic upsert)

## Rate limiting across instances:
- Current: in-memory (single instance)
- Production:
  - Use Redis
  - Key: rate:{userId}
  - Use sliding window or token bucket
  - Atomic LUA script for correctness

## Observability:
- Fastify logger (pino)
- Metrics:
  - RPS
  - 429 rate
  - DB error rate
- Add Prometheus + Grafana

## Failure modes:
- DB failure:
  - retry with exponential backoff
- Partial outage:
  - degrade reads
- Duplicate prevention:
  - ensured via DB constraint

## 10k RPS design:
- API layer: Node.js (cluster mode)
- Load balancer: Nginx / ELB
- DB:
  - SQLite → PostgreSQL
  - Read replicas
- Cache:
  - Redis (rate limit + idempotency cache)
- Queue:
  - Kafka / SQS for async processing

## Cost (rough):
- 3–5 app servers
- 1 primary DB + replicas
- Redis cluster