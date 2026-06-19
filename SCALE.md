# Scale Plan

## Data Model/Indexes

### Local assignment schema

`signals` stores accepted signal records:

- `id`: integer primary key.
- `user_id`: signal owner and GET filter key.
- `type`: caller-provided signal type.
- `payload`: caller-provided string payload.
- `idempotency_key`: optional request idempotency key.
- `created_at`: creation timestamp in milliseconds.

Indexes and constraints:

- `idempotency_key` has a unique constraint so duplicate idempotent POSTs cannot create duplicate signals.
- `(user_id, created_at)` supports `GET /v1/signals?userId=...` reads.
- Query ordering is `created_at DESC, id DESC`; for production the supporting index should be `(user_id, created_at DESC, id DESC)`.

`rate_limits` stores local fixed-window counters:

- `user_id`: rate-limit subject.
- `window_start`: start timestamp for the minute window.
- `count`: consumed requests in that window.
- Primary key: `(user_id, window_start)`.

## Idempotency Across Instances

The local assignment implementation uses SQLite with a DB-level unique constraint on `idempotency_key` and transactional `INSERT OR IGNORE` plus read-back. That avoids application-level check-then-insert races and survives process restarts because the key and created signal are persisted.

In production, use PostgreSQL or another strongly consistent primary database for idempotency. Keep a unique key on `idempotency_key`, or use a dedicated idempotency table keyed by `Idempotency-Key` with the created signal id or response metadata. In many production APIs, `UNIQUE(user_id, idempotency_key)` is preferable so two different users can safely reuse the same client-generated idempotency key. On conflict, return the canonical stored signal instead of attempting another insert.

If clients retry after a timeout or partial response failure, the retry uses the same idempotency key and receives the original signal. This keeps retries safe even when the first request committed but the client never saw the response.

## Rate Limiting Across Instances

The local implementation stores fixed-window counters in SQLite and increments `(user_id, window_start)` in a transaction. SQLite transactions are enough for the assignment/local tests and provide correctness for a shared local DB file, but SQLite should not be treated as production distributed rate-limit infrastructure.

For production distributed rate limiting, use Redis/Valkey with an atomic Lua script or a managed rate-limit service:

- Key format: `rl:signals:{userId}:{windowStart}`.
- On each POST, atomically `INCR` the key.
- If the increment creates the key, set TTL to the remaining window length plus a small buffer.
- Return the updated count, remaining quota, and reset time from the script.
- Reject requests above `RATE_LIMIT_PER_MIN` with `429` and `Retry-After`.

This keeps rate-limit decisions consistent across horizontally scaled Fastify instances.

## Observability

Logs:

- request id, route, method, status, latency
- user id when available
- idempotency create/replay outcome
- rate-limit allow/reject outcome
- DB retry count and final DB error if retries fail

Metrics:

- request rate by endpoint and status code
- POST create count and idempotent replay count
- rate-limit rejects
- DB operation latency and retry attempts
- SQLite/Postgres lock or busy errors
- queue depth if asynchronous ingestion is added

Alerts:

- elevated `5xx`
- sustained DB retries or DB unavailable responses
- rate-limit store errors
- Redis/Valkey latency or error spikes
- Postgres connection pool saturation
- unusual rate-limit reject spikes

## Failure Modes

DB down:

- Retry transient failures with bounded exponential backoff and jitter.
- Return `503` after retries are exhausted.
- Keep idempotency in the database so successful commits are not duplicated by later retries.

Partial write/response failure:

- A request may commit but the client may lose the response.
- Retrying with the same `Idempotency-Key` returns the original signal instead of inserting again.

Retry behavior:

- Retry only transient database failures such as lock/busy errors and simulated `DB_FAIL_RATE` failures.
- Do not retry validation or authentication failures.
- Rely on the unique idempotency constraint during retry so duplicated writes are not possible.

Rate-limit store failure:

- For strict abuse protection, fail closed with `503` or `429`.
- For availability-first products, fail open briefly with alerts and tight SLO tracking.
- The chosen policy should be explicit and monitored.

Partial outage:

- Shed load at the edge when DB or Redis/Valkey is degraded.
- Reduce expensive reads and keep write paths idempotent.
- Preserve enough logs/metrics to reconcile accepted writes after recovery.

## 10k RPS Design Sketch

Traffic and app tier:

- Put an L7 load balancer or API gateway in front of multiple stateless Fastify instances.
- Scale Fastify horizontally across containers/VMs based on CPU, latency, and queue depth.
- Keep API-key validation cheap and local, or move it to the gateway if keys become numerous.

Storage:

- Use PostgreSQL instead of SQLite for production.
- Use PgBouncer/RDS Proxy for connection pooling.
- Keep indexes for idempotency and `user_id + created_at/id` ordering.
- Use read replicas for list-heavy workloads if read freshness allows it.

Rate limiting and caching:

- Use Redis/Valkey for atomic distributed rate limiting.
- Cache hot GET responses only when freshness requirements allow it.
- Use short TTLs and invalidate or bypass cache for users with very recent writes if strong freshness is required.

Queues:

- For heavier ingestion, reserve idempotency synchronously, enqueue accepted work to Kafka/SQS/Pub/Sub, and process downstream asynchronously.
- Return the canonical accepted signal id once the reservation/write is durable.
- Use consumers with idempotent processing to avoid duplicate downstream side effects.

Horizontal scale:

- Add Fastify instances behind the load balancer.
- Keep app instances stateless.
- Scale PostgreSQL vertically first, then add replicas/partitioning if data volume requires it.
- Scale Redis/Valkey with managed clustering if rate-limit traffic becomes the bottleneck.

Rough cost ballpark:

- Small production baseline, around $150-$500/month: load balancer, 3 Fastify instances, managed PostgreSQL primary, managed Redis/Valkey, and observability.
- Moderate 10k RPS setup, around $1k-$5k+/month: 6-12 Fastify instances, PostgreSQL primary plus read replica, PgBouncer/RDS Proxy, managed Redis/Valkey, log/metrics platform, and optional queue.
- Actual cost depends on cloud provider, region, HA requirements, retention, payload size, Redis/Valkey throughput, DB size, and log volume.
