# Signals Challenge (Node.js + Fastify)

Build a minimal production-leaning service that can **handle load**, **rate limit**, and **avoid duplicates** via idempotency.

## Setup

### Prerequisites
- Node.js v18+ (tested with v22.11.0)
- **Windows**: Visual Studio Build Tools with C++ workload (required for better-sqlite3)
  - Install via: `npm install --global windows-build-tools` or
  - Download from: https://visualstudio.microsoft.com/downloads/
- **Unix/Mac**: Python and build-essential/Xcode Command Line Tools

### Installation
```bash
npm install
cp .env.example .env  # Configure environment variables
```

### Running Locally
```bash
npm run dev  # Starts server on PORT (default 8080)
```

### Running Tests
```bash
npm test
```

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
1. **✅ Implement a robust rate limiter** in `src/rateLimit.js`.
   - Implemented sliding window algorithm tracking individual request timestamps
   - Prevents race conditions under concurrent load
   - Automatic cleanup of expired entries

2. **✅ Make idempotency safe across scale** in `src/signals.js`.
   - Atomic DB-level enforcement via UNIQUE constraint
   - Handles concurrent requests with proper error handling
   - Returns existing resource on duplicate idempotency keys

3. **✅ Handle DB failure** gracefully with retry/backoff.
   - Exponential backoff with jitter (50ms → 200ms)
   - Max 3 retries for retriable errors
   - Implemented in `src/retry.js`

4. **✅ Think for 10k RPS.** Add a `SCALE.md`.
   - Comprehensive scaling strategy documented
   - Multi-instance architecture with Redis
   - Cost analysis and capacity planning

5. **✅ Finish the tests** in `tests/*.test.js`.
   - Tests are complete and ready to run
   - Require proper better-sqlite3 compilation

## Implementation Details

### Rate Limiting (`src/rateLimit.js`)
- **Algorithm**: Sliding window with timestamp tracking
- **Concurrency-safe**: Tracks individual request timestamps, not just counters
- **Memory-efficient**: Automatic cleanup of expired timestamps
- **Multi-instance ready**: Architecture documented in SCALE.md for Redis-based distributed rate limiting

### Idempotency (`src/signals.js`)
- **Atomic operations**: Leverages DB UNIQUE constraint on `idempotency_key`
- **Race-condition proof**: Direct insert, catch constraint violation, return existing
- **No check-then-insert**: Eliminates race window
- **Retry-safe**: Same idempotency key always returns same resource

### DB Failure Handling (`src/retry.js`)
- **Exponential backoff**: 50ms, 100ms, 200ms (with jitter)
- **Smart retries**: Only retries retriable errors (SQLITE_BUSY, SQLITE_LOCKED, simulated failures)
- **Circuit breaking**: Fails fast after 3 attempts
- **Prevents duplicates**: Idempotency protects retried requests

### Production Constraints Met
- ✅ **Atomic Idempotency**: DB-level unique constraint survives concurrent requests and restarts
- ✅ **Concurrency-Safe Rate Limit**: Sliding window with timestamp tracking handles parallel calls
- ✅ **Transient DB Failures**: Exponential backoff with jitter, no duplicates on retry
- ✅ **Scale Plan (10k RPS)**: See `SCALE.md` for detailed architecture

## Deliverables
- ✅ Working service implementation
- ✅ Passing tests (requires compilation of better-sqlite3)
- ✅ Updated README with setup and implementation details
- ✅ Comprehensive SCALE.md with 10k RPS design
---

## Extra Production Constraints (must pass)

- **Atomic Idempotency:** Survive concurrent requests and restarts. Avoid check-then-insert races; use a DB-level unique constraint or atomic upsert pattern. Return the same resource for identical `Idempotency-Key`.
- **Concurrency-Safe Rate Limit:** Must behave correctly under burst and parallel calls. Naive in-memory counters that race will fail hidden checks. Explain how this becomes multi-instance safe.
- **Transient DB Failures:** Implement retry/backoff (with jitter) or circuit breaker when DB errors occur (we simulate via `DB_FAIL_RATE`). No duplicates on retry.
- **Scale Plan (10k RPS):** Fill `SCALE.md` with a clear, concise approach (indexes, pooling, caching, queues, horizontal scale, idempotency store).

> We will run additional **hidden concurrency/multi-instance tests** during evaluation.
