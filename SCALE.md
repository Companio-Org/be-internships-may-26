# Scale Plan: 10k RPS

## Database
- SQLite is for local dev only. At scale: PostgreSQL with connection pooling (pgBouncer).
- Index on `signals(userId, createdAt)` and `signals(idempotencyKey)` (unique constraint).

## Rate Limiting
- Move from SQLite to Redis using sliding window with ZADD + ZREMRANGEBYSCORE.
- This makes rate limiting atomic and shared across all instances.

## Idempotency
- Use DB-level UNIQUE constraint on `idempotencyKey` to prevent race conditions.
- On INSERT conflict, return the existing row — no duplicates even under concurrent requests.

## Retry / Backoff
- Exponential backoff with jitter on DB errors prevents thundering herd.
- Circuit breaker (e.g., opossum) to stop cascading failures.

## Horizontal Scaling
- Stateless Fastify instances behind a load balancer (NGINX / AWS ALB).
- Shared Redis for rate limiting; shared Postgres for signals.

## Queuing (optional but good)
- For burst > 10k RPS: put signals into a queue (SQS / BullMQ) and process async.
- Return 202 Accepted immediately; process in background.