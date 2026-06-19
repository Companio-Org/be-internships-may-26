# Signals Challenge (Node.js + Fastify)

### Setup

  npm install

### Environment variables

| Variable | Default | Description |
|---|---|---|
| API_KEYS | test-key-1,test-key-2 | Comma-separated valid API keys |
| RATE_LIMIT_PER_MIN | 5 | Max requests per userId per minute |
| DB_FAIL_RATE | 0 | Probability of simulated DB failure (0–1) |
| PORT | 3000 | HTTP port |

### Running

  node src/server.js

### Running tests

  npx vitest run

### Notes

- Rate limiter is per-process (in-memory). For multi-instance deployments, replace with Redis. See SCALE.md.
- Idempotency is durable across restarts via SQLite. DB file is at data/signals.db.
