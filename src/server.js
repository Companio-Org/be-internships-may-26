import Fastify from 'fastify';
import dotenv from 'dotenv';
import { checkRateLimit, RateLimitError } from './rateLimit.js';
import { createSignal, getSignals } from './signals.js';

dotenv.config();

const PORT = parseInt(process.env.PORT || '3000', 10);
const apiKeys = (process.env.API_KEYS || 'test-key-1,test-key-2').split(',').map(s => s.trim());

const app = Fastify({ logger: true });

app.addHook('preHandler', async (req, reply) => {
  if (req.url === '/healthz') return;
  const key = req.headers['x-api-key'];
  if (!key || !apiKeys.includes(key)) {
    return reply.code(401).send({ error: 'unauthorized' });
  }
});

app.get('/healthz', async () => {
  return { status: 'ok', timestamp: Date.now() };
});

app.post('/v1/signals', async (req, reply) => {
  const { userId, type, payload = {} } = req.body || {};
  if (!userId || !type) {
    return reply.code(400).send({ error: 'missing_required_fields' });
  }

  const idempotencyKey = req.headers['idempotency-key'];

  try {
    checkRateLimit(userId);
  } catch (err) {
    if (err instanceof RateLimitError) {
      return reply.code(429).send({ error: 'rate_limit_exceeded', retryAfter: err.retryAfter });
    }
    throw err;
  }

  try {
    const signal = await createSignal(userId, type, payload, idempotencyKey);
    return reply.code(201).send(signal);
  } catch (err) {
    if (err.message === 'service_unavailable') {
      return reply.code(503).send({ error: 'service_unavailable' });
    }
    throw err;
  }
});

app.get('/v1/signals', async (req, reply) => {
  const { userId, limit } = req.query;
  if (!userId) {
    return reply.code(400).send({ error: 'missing_required_fields' });
  }

  try {
    checkRateLimit(userId);
  } catch (err) {
    if (err instanceof RateLimitError) {
      return reply.code(429).send({ error: 'rate_limit_exceeded', retryAfter: err.retryAfter });
    }
    throw err;
  }

  const signals = await getSignals(userId, limit ? parseInt(limit, 10) : undefined);
  return reply.send({ signals, count: signals.length });
});

if (!process.env.VITEST) {
  app.listen({ host: '0.0.0.0', port: PORT }).catch(err => {
    app.log.error(err);
    process.exit(1);
  });
}

export default app;
