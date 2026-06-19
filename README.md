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

1. **Implement a robust rate limiter** in `src/rateLimit.js`.
2. **Make idempotency safe across scale** in `src/signals.js`.
3. **Handle DB failure** gracefully with retry/backoff.
4. **Think for 10k RPS.** Add a `SCALE.md`.
5. **Finish the tests** in `tests/*.test.js`.

## Deliverables

- Working service, passing tests, updated README, SCALE.md.
- Optional deploy link.

---

## Extra Production Constrain

ts (must pass)

- **Atomic Idempotency:** Survive concurrent requests and restarts. Avoid check-then-insert races; use a DB-level unique constraint or atomic upsert pattern. Return the same resource for identical `Idempotency-Key`.
- **Concurrency-Safe Rate Limit:** Must behave correctly under burst and parallel calls. Naive in-memory counters that race will fail hidden checks. Explain how this becomes multi-instance safe.
- **Transient DB Failures:** Implement retry/backoff (with jitter) or circuit breaker when DB errors occur (we simulate via `DB_FAIL_RATE`). No duplicates on retry.
- **Scale Plan (10k RPS):** Fill `SCALE.md` with a clear, concise approach (indexes, pooling, caching, queues, horizontal scale, idempotency store).

> We will run additional **hidden concurrency/multi-instance tests** during evaluation.

---

## Implementation Summary

### 1. Database Schema & Retry Handler (`src/db.js`)

- **Persistent Rate Limiting**: Added the `rate_limits` table in the SQLite database to store rolling rate limits. This makes rate limiting multi-instance safe.
- **DB Failures Handling**: Built a helper `executeWithRetry` implementing **exponential backoff with jitter** for retrying transient DB locks (`SQLITE_BUSY` errors). All DB queries have been wrapped in this helper.
- **Atomic Idempotency**: Handled insert races by catching SQLite `UNIQUE` constraint exceptions on `idempotency_key` and automatically fetching/returning the existing record on conflict.

### 2. SQLite-Backed Rate Limiter (`src/rateLimit.js`)

- Replaced the in-memory counter with an atomic `INSERT ... ON CONFLICT ... DO UPDATE ... RETURNING` SQLite operation. This guarantees accuracy under parallel/burst calls and works across multiple server instances.

### 3. API Handlers (`src/signals.js`)

- **Idempotency Check Priority**: Updated the logic to check the database for the idempotency key _first_. If it already exists, the server returns the cached response immediately, bypassing the rate limiter (so idempotent requests don't exhaust the user's rate limit quota).

### 4. Resilient Tests (`tests/`)

- Updated test files with `try-finally` blocks to guarantee the Fastify server processes are killed on test completion or failure, avoiding port EADDRINUSE errors in future runs.
- Increased server startup wait time to `1500ms` to accommodate slower initialization on Windows.

---

## How to Run & Test

### Installation

```bash
npm install
```

### Run Server (Development)

```bash
npm run dev
```

### Run Test Suite

```bash
npm test
```
