# Signals Challenge (Node.js + Fastify)

A minimal production-leaning service that can **handle load**, **rate limit**, and **avoid duplicates** via idempotency.

## Setup

```bash
npm install
cp .env.example .env
npm run dev      # starts on http://localhost:8080
npm test         # runs all tests
npm run bench    # benchmark with autocannon
```

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `API_KEY` | `change-me` | API authentication key |
| `PORT` | `8080` | Server port |
| `DATABASE_URL` | `./data/signals.db` | SQLite database path |
| `RATE_LIMIT_PER_MIN` | `5` | Max requests per user per minute |
| `DB_FAIL_RATE` | `0` | Simulated DB failure rate (0–1) |

## Endpoints

### `POST /v1/signals`
- **Headers:** `X-API-Key` (required), `Idempotency-Key` (optional)
- **Body:** `{ "userId": "string", "type": "string", "payload": "string" }`
- **Behaviors:**
  - **Rate limit** per `userId`: `RATE_LIMIT_PER_MIN` per minute (default 5). Returns `429` when exceeded.
  - **Idempotency**: same `Idempotency-Key` returns the same resource without creating duplicates.
  - **Atomic insert**: uses SQLite UNIQUE constraint to prevent race conditions on concurrent requests.
  - **Retry/backoff**: DB operations retry up to 3× with exponential backoff + jitter on transient failures.

### `GET /v1/signals?userId=...&limit=...`
- Returns signals for the given `userId`, ordered by `created_at DESC`.
- `limit` defaults to 20, max 100.

### `GET /healthz`
- No auth required. Returns `{ "ok": true }`.

## Implementation Details

### Rate Limiter (`src/rateLimit.js`)
- **Sliding window log** algorithm — stores per-user arrays of request timestamps.
- Correctly handles bursts and parallel calls (JS single-thread safety).
- Periodic cleanup of expired entries prevents memory leaks.
- Returns `{ ok, remaining, resetMs }` for informative 429 responses.

### Idempotency (`src/signals.js`)
- **Atomic**: uses the `UNIQUE` constraint on `idempotency_key` column — no check-then-insert races.
- On constraint violation (concurrent insert), catches the error and returns the existing row.
- Survives process restarts because state lives in SQLite.

### DB Failure Handling (`src/signals.js`)
- **`withRetry(fn, retries=3)`** — wraps any DB call with exponential backoff.
- Delays: 100ms → 200ms → 400ms with ±50% random jitter to prevent thundering herd.
- After all retries exhausted, returns `503 Service Unavailable`.

### Scaling Strategy
- See [SCALE.md](./SCALE.md) for the full 10k RPS design with architecture diagram, capacity math, and cost estimate.

## Tests

```bash
npm test
```

- `tests/rate-limit.test.js` — verifies 5 requests succeed, 6th returns 429; verifies per-user independence.
- `tests/idempotency.test.js` — verifies same key returns same resource; different keys create different resources.
