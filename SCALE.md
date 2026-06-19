# Scale Plan (10k RPS)

## Database
- Use PostgreSQL instead of SQLite for production.
- Create indexes on user_id, created_at and idempotency_key.
- Keep idempotency_key unique at database level.

## Rate Limiting
- Replace in-memory Map with Redis.
- Use atomic INCR and EXPIRE commands.
- Supports multiple application instances.

## Idempotency
- Store idempotency keys in database with UNIQUE constraint.
- Handle duplicate inserts by returning existing resource.
- Prevent race conditions during concurrent requests.

## Reliability
- Add retry with exponential backoff and jitter for transient database failures.
- Use connection pooling.
- Add circuit breaker for repeated failures.

## Horizontal Scaling
- Run multiple Fastify instances behind a load balancer.
- Use Redis for shared rate limiting.
- Use PostgreSQL primary/replica architecture.

## Performance
- Cache frequently accessed data.
- Use async queues for heavy background processing.
- Monitor latency, throughput and error rates.