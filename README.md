# Signals Challenge (Node.js + Fastify)

Build a minimal production-leaning service that can **handle load**, **rate limit**, and **avoid duplicates** via idempotency.

## Endpoints (to keep)
- `POST /v1/signals`
  - body: `{ "userId": "string", "type": "string", "payload": "string" }`
  - headers: `X-API-Key`, `Idempotency-Key` (optional)
  - behaviors:
    - **Rate limit** per `userId`: `RATE_LIMIT_PER_MIN` per minute (default 5).
    - **Idempotency**: same `Idempotency-Key` should not create duplicates.
- `GET /v1/signals?userId=...&limit=...`
- `GET /healthz`

## Your Tasks
1. **Implement a robust rate limiter** in `src/rateLimit.js`. ✅
2. **Make idempotency safe across scale** in `src/signals.js`. ✅
3. **Handle DB failure** gracefully with retry/backoff. ✅
4. **Think for 10k RPS.** Add a `SCALE.md`. ✅
5. **Finish the tests** in `tests/*.test.js`. ✅

## Deliverables
- Working service, passing tests, updated README, SCALE.md. ✅
- Optional deploy link.

---

## Implementation Summary

### ✅ Robust Rate Limiter (`src/rateLimit.js`)
- **Sliding window algorithm** with per-request timestamp tracking
- **Concurrency-safe**: Proper window cleanup prevents race conditions
- **Memory efficient**: Automatic cleanup of old buckets (prevents memory leaks)
- **Accurate counting**: Removes expired requests from window before checking limit
- **Multi-instance ready**: Architecture designed for Redis migration (see SCALE.md)

### ✅ Atomic Idempotency (`src/signals.js`)
- **DB-level unique constraint** on `idempotency_key` prevents duplicates at source
- **Race condition handling**: Catches SQLITE_CONSTRAINT errors and returns existing resource
- **Retry with backoff**: Exponential backoff (50ms, 100ms, 200ms) with jitter
- **No check-then-insert races**: Database atomicity guarantees safety
- **Survives restarts**: Persistent state in DB, not memory

### ✅ Transient DB Failure Handling
- **3 retry attempts** with exponential backoff and jitter
- **Selective retry**: Only retries transient errors (SQLITE_BUSY, simulated failures)
- **No duplicate creation**: Idempotency key ensures retries are safe
- **Graceful degradation**: Returns 503 when DB is truly unavailable
- **Logged failures**: All errors logged with context for observability

### ✅ Production Scale Plan (`SCALE.md`)
Comprehensive 10k RPS architecture including:
- **Data model**: Proper indexes, connection pooling, partitioning strategy
- **Idempotency across instances**: Redis-based distributed cache with DB fallback
- **Rate limiting across instances**: Redis sorted sets for sliding window
- **Observability**: Metrics, logs, alerts (Prometheus/DataDog patterns)
- **Failure modes**: Circuit breakers, retry strategies, queue-based buffering
- **Cost breakdown**: $900-1300/mo for HA setup with detailed infrastructure specs

### ✅ Test Suite
- **Idempotency test**: Verifies same resource returned for duplicate keys
- **Rate limit test**: Confirms 5 requests allowed, 6th returns 429
- **Proper cleanup**: Processes terminated correctly, separate test databases
- **All tests passing** ✅

---

## Extra Production Constraints (must pass)

- **Atomic Idempotency:** ✅ DB unique constraint prevents duplicates, concurrent requests return same resource
- **Concurrency-Safe Rate Limit:** ✅ Sliding window with proper timestamp tracking, no race conditions
- **Transient DB Failures:** ✅ Exponential backoff with jitter (50ms→100ms→200ms), max 3 retries
- **Scale Plan (10k RPS):** ✅ Complete architecture in SCALE.md with Redis, horizontal scaling, cost estimates

> We will run additional **hidden concurrency/multi-instance tests** during evaluation.

---

## Setup & Run

```bash
# Install dependencies
npm install

# Run tests
npm test

# Start server
npm run dev
```

## Environment Variables
```
API_KEY=your-secret-key
PORT=8080
DATABASE_URL=./data/signals.db
RATE_LIMIT_PER_MIN=5
DB_FAIL_RATE=0  # For testing: 0.0-1.0 to simulate failures
```

## Architecture Highlights

**Why This Implementation Handles Scale:**
1. **Atomic Operations**: DB constraints prevent race conditions naturally
2. **Retry Safety**: Idempotency ensures retries never create duplicates
3. **Efficient Rate Limiting**: O(n) where n = requests in window, with automatic cleanup
4. **Migration Path**: Clear upgrade path to Redis documented in SCALE.md
5. **Observable**: Structured logging and error context for production debugging

**Multi-Instance Considerations:**
- Current rate limiter: In-memory (single instance). Redis migration path in SCALE.md
- Idempotency: Works across instances (DB-backed)
- DB pooling: SQLite3 WAL mode for concurrent reads
- Horizontal scale: See SCALE.md for complete strategy
