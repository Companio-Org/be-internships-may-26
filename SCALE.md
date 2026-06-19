# Scaling to 10k RPS

## API Layer
- Stateless Fastify instances
- Horizontal scaling behind a load balancer
- Auto-scaling based on CPU and latency

## Rate Limiting
- Redis-backed distributed rate limiter
- Atomic INCR + EXPIRE operations
- Shared across all instances

## Idempotency
- Database UNIQUE constraint on idempotency_key
- Atomic insert pattern
- Redis cache for quick lookups

## Database
- Index on user_id, created_at
- Index on idempotency_key
- Connection pooling
- Read replicas for GET traffic

## Reliability
- Retry with exponential backoff and jitter
- Circuit breaker for persistent failures
- Monitoring and alerting

## Async Processing
- Queue (Kafka/SQS/RabbitMQ) for heavy workloads
- Background workers for non-critical tasks