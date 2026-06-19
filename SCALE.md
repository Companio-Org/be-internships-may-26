# Scale Plan

## Data model / indexes

* Keep a UNIQUE constraint on `idempotency_key` to prevent duplicate signal creation.
* Index `(user_id, created_at)` for efficient retrieval of recent signals.
* Use partitioning/sharding when data volume grows significantly.

## Idempotency across instances

* Store idempotency keys in a shared database.
* Enforce uniqueness using a database-level UNIQUE constraint.
* Use atomic insert/upsert operations to avoid race conditions between concurrent requests.
* On duplicate key conflicts, return the previously created resource.

## Rate limiting across instances

* Replace in-memory rate limiting with Redis.
* Use atomic Redis `INCR` and `EXPIRE` operations.
* Maintain counters per user and time window.
* Ensures consistent limits across multiple application instances.

## Observability (logs / metrics / alerts)

* Structured JSON logging.
* Metrics collection using Prometheus.
* Dashboards using Grafana.
* Alerts for high error rates, increased latency, database failures, and rate-limit spikes.

## Failure modes (DB down / partial outages / retries)

* Retry transient database failures using exponential backoff with jitter.
* Circuit breaker to avoid overwhelming an unhealthy database.
* Graceful degradation where possible.
* Ensure idempotency is preserved during retries.

## 10k RPS design sketch

* Multiple stateless Fastify instances behind a load balancer.
* Redis cluster for rate limiting and caching.
* PostgreSQL with connection pooling and read replicas.
* Queue-based processing (Kafka/RabbitMQ) for heavy asynchronous workloads.
* Horizontal autoscaling based on CPU, memory, and request latency.
* CDN and edge caching for static assets and repeated reads.

## Cost considerations

* Application tier: horizontally scaled containers or Kubernetes pods.
* Redis cluster for shared state.
* Managed PostgreSQL with replicas.
* Monitoring stack (Prometheus/Grafana or cloud-native alternatives).
* Queue infrastructure for asynchronous processing.
