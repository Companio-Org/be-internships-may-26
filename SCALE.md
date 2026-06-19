# Scale Plan for 10k RPS

To handle 10,000 requests per second, the service must transition from a single-node stateful architecture to a distributed, stateless model.

## 1. Concurrency-Safe Rate Limiting
- **Current Bottleneck**: In-memory map (`src/rateLimit.js`) is isolated per Node.js process and loses state on restart.
- **Solution**: Move to a central **Redis** instance. Implement a Token Bucket or Sliding Window Log via Redis `EVAL` (Lua scripting) to guarantee atomic, multi-instance rate limits. 

## 2. Distributed Database
- **Current Bottleneck**: SQLite locks on concurrent writes and cannot be cleanly shared across multiple application containers.
- **Solution**: Migrate to **PostgreSQL**.
- **Atomic Idempotency**: Utilize PostgreSQL's `INSERT ... ON CONFLICT (idempotency_key) DO UPDATE` to maintain the exact same atomic safety we currently have without distributed locks.
- **Pooling**: Add PgBouncer to manage high-throughput connection pooling.

## 3. Horizontal Pod Autoscaling (HPA)
- Containerize the Fastify service and deploy via Kubernetes behind an Ingress/ALB load balancer.
- Because rate limits and DB state have been pushed out to external robust services (Redis & Postgres), the Node instances are now completely stateless and can dynamically autoscale horizontally based on CPU utilization.

## 4. Asynchronous Queue (Optional)
- If write throughput to Postgres maxes out, ingest the signal data into a queue (e.g., Apache Kafka or AWS SQS) first. Return `202 Accepted` and let a backend worker batch-insert the signals into the DB asynchronously.
