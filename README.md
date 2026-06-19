# Signals Challenge

## Project Overview

This is a Node.js + Fastify service for accepting and listing user signals. It is intentionally small, but includes production-leaning behavior for API-key authentication, per-user rate limiting, idempotent signal creation, and transient database failure retry.

The service keeps these endpoints:

- `POST /v1/signals`
- `GET /v1/signals?userId=...&limit=...`
- `GET /healthz`

Signals are stored in SQLite for the assignment. Idempotency and rate limiting are backed by database constraints/transactions so concurrent requests do not rely on race-prone in-memory counters.

## Setup

```bash
npm install
cp .env.example .env
```

Run the service:

```bash
npm start
```

Development run command:

```bash
npm run dev
```

Run tests:

```bash
npm test
```

## Environment Variables

- `API_KEY`: API key required by all non-health endpoints. Defaults to `change-me`.
- `PORT`: HTTP port for the Fastify server. Defaults to `8080`.
- `DATABASE_URL`: SQLite database path. Defaults to `./data/signals.db`.
- `RATE_LIMIT_PER_MIN`: per-`userId` fixed-window request limit per minute. Defaults to `5`.
- `DB_FAIL_RATE`: simulated transient database failure probability for testing retry behavior. Defaults to `0`.
- `DB_FAIL_SEQUENCE`: optional deterministic test-only failure sequence, for example `1,0`.

## API Examples

### GET /healthz

```bash
curl http://localhost:8080/healthz
```

Response:

```json
{ "ok": true }
```

### POST /v1/signals

```bash
curl -X POST http://localhost:8080/v1/signals \
  -H "content-type: application/json" \
  -H "x-api-key: change-me" \
  -d '{"userId":"u1","type":"note","payload":"hello"}'
```

New signal responses return `201`:

```json
{
  "id": 1,
  "userId": "u1",
  "type": "note",
  "payload": "hello",
  "idempotencyKey": null,
  "createdAt": 1710000000000
}
```

### POST /v1/signals with Idempotency-Key

```bash
curl -X POST http://localhost:8080/v1/signals \
  -H "content-type: application/json" \
  -H "x-api-key: change-me" \
  -H "idempotency-key: signal-u1-001" \
  -d '{"userId":"u1","type":"note","payload":"hello"}'
```

The first request creates the signal with `201`. Repeating the request with the same `Idempotency-Key` returns `200` and the same stored resource without creating a duplicate.

### GET /v1/signals?userId=...&limit=...

```bash
curl -H "x-api-key: change-me" \
  "http://localhost:8080/v1/signals?userId=u1&limit=20"
```

Response:

```json
{
  "items": [
    {
      "id": 1,
      "userId": "u1",
      "type": "note",
      "payload": "hello",
      "idempotencyKey": "signal-u1-001",
      "createdAt": 1710000000000
    }
  ]
}
```

`limit` is clamped to a safe range of `1` to `100`. Missing, invalid, or negative values fall back to the default of `20`, so SQLite cannot treat a negative limit as unlimited. Results are ordered by newest first using `created_at DESC, id DESC`.

## Status Codes

- `200`: successful `GET /healthz`, successful `GET /v1/signals`, or idempotent replay of an existing signal.
- `201`: new signal created by `POST /v1/signals`.
- `400`: invalid POST body or invalid/missing required query data.
- `401`: missing or invalid `X-API-Key`.
- `429`: rate limit exceeded. The response includes `Retry-After`.
- `503`: database unavailable after retry attempts are exhausted.

Error responses use this shape:

```json
{ "error": "error_code" }
```

## Idempotency Behavior

`Idempotency-Key` is optional. When it is provided, the service uses a database-level unique constraint and transactional insert-or-return behavior. The same key returns the original stored signal, even if a later request sends a different body. This avoids check-then-insert races and survives process restarts because the key is persisted in SQLite.

## Rate Limiting Behavior

Rate limiting is per `userId`, not per IP or API key. The limit is controlled by `RATE_LIMIT_PER_MIN` and defaults to `5` requests per minute. The local implementation stores fixed-window counters in SQLite and increments them inside a transaction, which keeps burst and parallel calls consistent for the shared local database.

When a request is blocked, the service returns `429` with the existing response body plus a `Retry-After` header computed from the current window reset time.

## Tests

```bash
npm test
```

The test suite starts isolated Fastify processes with unique temporary SQLite databases. It covers plain POST creation, idempotent replay, concurrent idempotency, GET filtering and limits, negative limit safety, missing/invalid API keys, invalid body, rate-limit rejection, concurrent rate-limit bursts, DB retry success, DB retry exhaustion, and no duplicate rows on retry.
