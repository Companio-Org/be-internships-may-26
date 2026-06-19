# Signals Service

A Node.js + Fastify service that accepts signals from users with per-user rate limiting and idempotency support.

## Setup

```bash
npm install
cp .env.example .env   # edit values as needed
npm run dev             # starts server on port 8080
```

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `API_KEY` | `change-me` | API key for authentication |
| `PORT` | `8080` | Server port |
| `DATABASE_URL` | `./data/signals.db` | SQLite database path |
| `RATE_LIMIT_PER_MIN` | `5` | Max requests per user per minute |
| `DB_FAIL_RATE` | `0` | Simulated DB failure rate (for testing) |

## Endpoints

### `POST /v1/signals`

Creates a signal. Requires `X-API-Key` header. Optionally accepts `Idempotency-Key` header to prevent duplicates.

```json
{ "userId": "string", "type": "string", "payload": "string" }
```

- `201` — created
- `200` — duplicate request (same idempotency key)
- `400` — invalid body
- `429` — rate limited
- `503` — database error

### `GET /v1/signals?userId=...&limit=...`

Returns signals for a user. Limit defaults to 20 (max 100).

### `GET /healthz`

Health check (no auth required).

## Features

- **Rate limiting**: sliding window per user, configurable via env.
- **Idempotency**: same `Idempotency-Key` always returns the same resource, even after restarts.
- **Retry with backoff**: DB operations retry on temporary failures with increasing delays.

## Tests

```bash
npm test
```

Covers rate limiting, idempotency (including concurrent requests and process restarts), retry logic, and input validation.

## Project Structure

```
src/
  server.js      – app setup, auth, routes
  signals.js     – request handlers
  db.js          – database operations, retry logic
  rateLimit.js   – sliding window rate limiter
tests/
  rate-limit.test.js
  retry.test.js
  idempotency.test.js
```
