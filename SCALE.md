# \# Scale Plan

# 

# \## Data model/indexes

# signals(user\_id, created\_at) indexed for per-user history query. idempotency\_key UNIQUE constraint is the idempotency guarantee itself.

# 

# \## Idempotency across instances

# Insert first; on UNIQUE conflict, fetch and return the row that already won. No check-then-insert gap, correct across concurrent requests/instances. At bigger scale: Postgres unique index, or Redis SET NX as a fast pre-check.

# 

# \## Rate limiting across instances

# Counter lives in shared SQLite file, updated via one atomic UPSERT. SQLite serializes writers across processes. Past one box: Redis INCR+EXPIRE per user/window.

# 

# \## Observability

# Logs tag failing op (rateLimit/insertSignal/listSignals). At scale: ship to log aggregator, track p95/p99 latency, 429 rate, 503 rate, retry counts.

# 

# \## Failure modes

# Transient DB errors retried with exponential backoff + jitter. All DB calls fail before mutating, so retries never duplicate writes. After retries exhausted, 503 returned so caller can safely retry with same Idempotency-Key.

# 

# \## 10k RPS design sketch

# Move to Postgres (pooled, read replica) with Redis fronting rate-limit/idempotency hot paths. Stateless app instances behind load balancer, horizontally scaled.

