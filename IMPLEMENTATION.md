# Implementation Report -- Signals Challenge

## Overview

This document covers the full implementation of the Signals Challenge service -- a production-grade Fastify API that handles load, enforces per-user rate limiting, and guarantees idempotency via atomic database operations. All five tasks from the project specification have been completed and verified with a 14-test suite.

---

## Table of Contents

1. [Task 1: Robust Rate Limiter](#task-1-robust-rate-limiter)
2. [Task 2: Atomic Idempotency](#task-2-atomic-idempotency)
3. [Task 3: DB Failure Handling with Retry/Backoff](#task-3-db-failure-handling-with-retrybackoff)
4. [Task 4: Scale Plan (10k RPS)](#task-4-scale-plan-10k-rps)
5. [Task 5: Test Suite](#task-5-test-suite)
6. [Test Results](#test-results)
7. [Environment Configuration](#environment-configuration)
8. [How to Run](#how-to-run)

---

## Task 1: Robust Rate Limiter

**File:** `src/rateLimit.js`

**Problem:**
The original rate limiter used a single-bucket fixed-window approach. When the window expired, the entire counter reset to zero. This created a boundary-burst vulnerability -- a user could send the maximum number of requests at the end of one window and again at the start of the next, effectively doubling their allowed throughput within a short span.

**Solution: Sliding Window Log**

Replaced the fixed-window counter with a sliding window log that stores individual request timestamps per user.

```javascript
// Per-user timestamp storage
const buckets = new Map(); // Map<userId, number[]>

export function checkAndConsume(userId, nowMs = Date.now()) {
  const windowStart = nowMs - WINDOW_MS;
  let timestamps = buckets.get(userId);

  // Prune entries outside the window
  while (timestamps.length > 0 && timestamps[0] <= windowStart) {
    timestamps.shift();
  }

  if (timestamps.length >= RATE) {
    return { ok: false, remaining: 0, resetMs: timestamps[0] + WINDOW_MS };
  }

  timestamps.push(nowMs);
  return { ok: true, remaining: RATE - timestamps.length, resetMs: timestamps[0] + WINDOW_MS };
}
```

**Key design decisions:**
- Each request timestamp is recorded individually, so the window slides continuously rather than resetting at fixed intervals.
- Denied requests are not recorded in the timestamp array, preventing them from consuming rate limit capacity.
- The `resetMs` field tells the client exactly when their oldest request will expire from the window.

**Concurrency safety:**
- Single-instance: JavaScript runs on a single thread. All Map mutations are atomic relative to each other within the event loop. No locks or mutexes are needed.
- Multi-instance: Documented in code. The in-memory Map would be replaced with a Redis Sorted Set (ZSET) keyed by userId, scored by timestamp, with `ZREMRANGEBYSCORE`, `ZCARD`, and `ZADD` wrapped in a Lua script for atomicity.

---

## Task 2: Atomic Idempotency

**Files:** `src/db.js`, `src/signals.js`

**Problem:**
The original code used a check-then-insert pattern:
```javascript
// UNSAFE -- race condition
const existing = getByIdemKey(idem);
if (existing) return existing;
insertSignal(...);
```

Under concurrent requests with the same idempotency key, both could pass the `getByIdemKey` check before either executes the insert, resulting in duplicate rows.

**Solution: INSERT OR IGNORE + SELECT**

Replaced with an atomic pattern that relies on the database-level UNIQUE constraint on `idempotency_key`:

```javascript
export function insertSignal(userId, type, payload, idemKey, nowMs) {
  if (idemKey) {
    // Atomic: attempt insert, silently ignore constraint violation
    const info = stmtInsertOrIgnore.run(userId, type, String(payload), idemKey, nowMs);

    if (info.changes === 0) {
      // Row already existed -- return the original
      const existing = stmtGetByIdem.get(idemKey);
      return { ...existing, _existed: true };
    }

    return { lastInsertRowid: info.lastInsertRowid, changes: info.changes, _existed: false };
  }

  // No idempotency key -- plain insert
  return stmtInsert.run(userId, type, String(payload), null, nowMs);
}
```

**Key design decisions:**
- The UNIQUE constraint on `idempotency_key` is the single source of truth for deduplication. No application-level locking is needed.
- `INSERT OR IGNORE` silently drops the insert if the key already exists (`changes === 0`), then a `SELECT` fetches the original row.
- The `_existed` flag on the return value lets the handler distinguish between a new insert and a deduplicated lookup, returning the correct response shape in both cases.
- Enabled `PRAGMA journal_mode = WAL` for better concurrent read/write throughput.
- All SQL statements are prepared once at module load and reused, eliminating per-request parse overhead.

---

## Task 3: DB Failure Handling with Retry/Backoff

**File:** `src/db.js`

**Problem:**
The original code caught database errors and immediately returned HTTP 503 with no retry. Every transient failure (simulated via `DB_FAIL_RATE`) was directly visible to the client.

**Solution: Exponential Backoff with Full Jitter**

Implemented a `withRetry(fn)` async wrapper:

```javascript
const MAX_RETRIES = 3;
const BASE_DELAY_MS = 50;

function jitteredDelay(attempt) {
  const cap = BASE_DELAY_MS * Math.pow(2, attempt);
  return Math.floor(Math.random() * cap);
}

export async function withRetry(fn) {
  let lastError;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return fn();
    } catch (err) {
      lastError = err;
      const isTransient =
        err.code === 'SQLITE_BUSY' ||
        err.code === 'SQLITE_LOCKED' ||
        err.message === 'simulated_db_failure';
      if (!isTransient || attempt === MAX_RETRIES) throw err;
      await sleep(jitteredDelay(attempt));
    }
  }
  throw lastError;
}
```

**Key design decisions:**
- **Full jitter** (`random(0, base * 2^attempt)`) prevents thundering herd when multiple requests retry simultaneously after a transient outage.
- **Transient detection:** Only `SQLITE_BUSY`, `SQLITE_LOCKED`, and simulated failures are retried. Permanent errors (schema violations, constraint errors other than idempotency) propagate immediately.
- **Retry safety:** Idempotent writes use `INSERT OR IGNORE`, so re-executing the same insert after a transient failure is a no-op. Non-idempotent writes are only retried on errors that occur before the INSERT commits.
- **Max 4 attempts** (1 initial + 3 retries) with delays of ~50ms, ~100ms, ~200ms caps. Total worst-case delay before 503: ~350ms.

Both `postSignal` and `getSignals` in `src/signals.js` wrap all DB calls in `withRetry`:

```javascript
const info = await withRetry(() => insertSignal(userId, type, payload, idem, t));
const rows = await withRetry(() => listSignals(userId, lim));
```

---

## Task 4: Scale Plan (10k RPS)

**File:** `SCALE.md`

The full scale plan is documented in `SCALE.md` at the project root. Summary of sections:

| Section | Approach |
|---------|----------|
| Data model / indexes | PostgreSQL with partitioned tables, partial unique index on idempotency_key |
| Idempotency across instances | DB UNIQUE constraint (already multi-instance safe) + Redis SET NX EX for hot-path cache |
| Rate limiting across instances | Redis ZSET sliding window with Lua script for atomicity |
| Observability | Pino structured logging, Prometheus metrics (request count, latency, retry count, error rate), alerting thresholds |
| Failure modes | Exponential backoff + circuit breaker (opossum), message queue buffering for full DB outage, read replica routing |
| 10k RPS architecture | 4-6 Node.js instances, PostgreSQL primary + 2 read replicas, Redis cluster, PgBouncer. Estimated cost: ~$1,350/month on AWS |

---

## Task 5: Test Suite

**Files:** `tests/idempotency.test.js`, `tests/rate-limit.test.js`, `tests/api.test.js`

### Idempotency Tests (4 tests)

| Test | What it verifies |
|------|-----------------|
| Same key returns same resource | Two sequential requests with identical Idempotency-Key return the same `id` and `idempotencyKey` |
| Concurrent duplicate prevention | 5 parallel requests with the same key produce exactly 1 unique `id` |
| Different keys create different resources | Two requests with different keys produce different `id` values |
| No key always creates new entries | Two requests without Idempotency-Key always produce different `id` values |

### Rate Limit Tests (4 tests)

| Test | What it verifies |
|------|-----------------|
| Basic limit enforcement | 5 requests succeed (200), 6th is rejected (429) |
| Per-user isolation | Exhausting userA's limit does not affect userB |
| Concurrent burst safety | 10 parallel requests with limit=5: at most 5 succeed, at least 5 blocked |
| Response metadata | 429 response body contains `error: "rate_limited"` and a numeric `resetMs` |

### API Tests (6 tests)

| Test | What it verifies |
|------|-----------------|
| Healthz endpoint | `GET /healthz` returns `{ ok: true }` without API key |
| Authentication | `POST /v1/signals` without X-API-Key returns 401 |
| Body validation | `POST /v1/signals` with missing fields returns 400 |
| Signal retrieval | `GET /v1/signals?userId=...` returns stored signals |
| Missing userId | `GET /v1/signals` without userId returns 400 |
| DB failure resilience | With DB_FAIL_RATE=0.95, service returns mix of 200 (retry succeeded) and 503 (retries exhausted) |

### Test infrastructure

- Each test spawns an isolated server on a unique port with a unique SQLite DB file.
- 600ms startup wait ensures the server is ready before sending requests.
- All server processes are killed in `finally` blocks to prevent port leaks.

---

## Test Results

### Idempotency Tests

```text
C:\Users\llaks\be-internships-may-26> node --test tests/idempotency.test.js
✔ idempotency returns same resource for same key (745.3429ms)
✔ concurrent requests with same idempotency key produce no duplicates (726.032ms)
✔ different idempotency keys create different resources (722.9729ms)
✔ requests without idempotency key always create new signals (719.7719ms)
ℹ tests 4
ℹ suites 0
ℹ pass 4
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 3008.9408
```

### Rate Limit Tests

```text
C:\Users\llaks\be-internships-may-26>
✔ rate limit: allow 5 per minute, 6th is 429 (748.3121ms)
✔ rate limit is per-user: different users have independent limits (724.81ms)
✔ rate limit under concurrent burst does not leak extra requests (736.8677ms)
✔ rate limit 429 response includes error and resetMs (720.1139ms)
ℹ tests 4
ℹ suites 0
ℹ pass 4
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 3023.8614
```

### API Tests

<!-- Paste the output of the API test run below -->
```text
C:\Users\llaks\be-internships-may-26>
✔ GET /healthz returns 200 ok without API key (737.2655ms)
✔ POST /v1/signals without API key returns 401 (719.6559ms)
✔ POST /v1/signals with missing fields returns 400 (722.8305ms)
✔ GET /v1/signals returns stored signals for user (720.958ms)
✔ GET /v1/signals without userId returns 400 (717.3676ms)
✔ service returns 503 on DB failure (2236.0346ms)
ℹ tests 6
ℹ suites 0
ℹ pass 6
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 5942.4258
```

<!-- Attach screenshot: API test results -->
<!-- ![API test results](./screenshots/api-tests.png) -->

---

### Server Startup

```text
C:\Users\llaks\be-internships-may-26>

signals-challenge-node@0.1.0 dev
node src/server.js

{"level":30,"time":1781859195395,"pid":68124,"hostname":"LAPTOP-ARK030BH","msg":"Server listening at http://0.0.0.0:8080"}
```

<!-- Attach screenshot: server running -->
<!-- ![Server running](./screenshots/server-startup.png) -->

---

## Environment Configuration

| Variable | Value | Purpose |
|----------|-------|---------|
| `API_KEY` | `change-me` | Shared secret for X-API-Key header authentication |
| `PORT` | `8080` | HTTP server listen port |
| `DATABASE_URL` | `./data/signals.db` | Path to SQLite database file (auto-created) |
| `RATE_LIMIT_PER_MIN` | `5` | Max POST requests per userId per 60-second window |
| `DB_FAIL_RATE` | `0` | Probability (0.0-1.0) of simulated transient DB failure |

No external API keys, third-party services, or cloud credentials are required. The service runs entirely locally with an embedded SQLite database.

---

## How to Run

```bash
# Install dependencies
npm install

# Start the server
npm run dev

# Run all tests
node --test tests/idempotency.test.js tests/rate-limit.test.js tests/api.test.js

# Run individual test suites
node --test tests/idempotency.test.js
node --test tests/rate-limit.test.js
node --test tests/api.test.js

# Benchmark (requires running server)
npm run bench
```

---

## Files Modified

| File | Action | Description |
|------|--------|-------------|
| `src/rateLimit.js` | Rewritten | Sliding window log rate limiter |
| `src/db.js` | Rewritten | Atomic idempotency, WAL mode, prepared statements, retry/backoff |
| `src/signals.js` | Rewritten | withRetry integration, atomic insert handling |
| `src/server.js` | Rewritten | buildApp factory for testability |
| `tests/idempotency.test.js` | Rewritten | 4 tests including concurrency |
| `tests/rate-limit.test.js` | Rewritten | 4 tests including burst and per-user isolation |
| `tests/api.test.js` | Created | 6 tests for endpoints, auth, DB failure |
| `SCALE.md` | Rewritten | Full 10k RPS architecture plan |
| `.env` | Created | Local environment configuration |
| `IMPLEMENTATION.md` | Created | This document |
