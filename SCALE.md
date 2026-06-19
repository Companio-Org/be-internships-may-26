# Scale Plan

How I'd scale this service for higher traffic (e.g. 10k requests/second).

## Database

- Switch from SQLite to **PostgreSQL** for better concurrency and connection handling.
- Use **connection pooling** to avoid opening a new DB connection per request.
- Add indexes on frequently queried columns (`user_id`, `created_at`, `idempotency_key`).

## Rate Limiting

- Move from in-memory counters to **Redis**. Store request timestamps in a sorted set per user and check the count before allowing a request.
- Redis is fast enough to handle this at scale, and all server instances share the same data.

## Idempotency

- Keep the **database unique constraint** on `idempotency_key` — this is the source of truth.
- Optionally cache recent idempotency keys in Redis to avoid hitting the DB on repeated requests.

## Retry / Backoff

- Keep exponential backoff with some randomness on retries so that multiple failing requests don't all retry at the same time.
- Only retry temporary errors (e.g. DB busy). Don't retry things like constraint violations.

## Caching

- Cache GET responses in Redis with a short TTL (e.g. 30s), invalidate on writes.

## Queues

- If write throughput becomes a bottleneck, push signals into a message queue and process them asynchronously with workers.

## Horizontal Scaling

- Run multiple stateless API server instances behind a load balancer.
- Rate limiting works across instances because it's in Redis.
- Idempotency works across instances because it's enforced by the database.

## Monitoring

- Structured JSON logs (Fastify already does this with pino).
- Track request rates, error rates, and response times.
- Set up alerts for high error rates or slow responses.
