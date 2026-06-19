import Fastify from 'fastify';

import dotenv from 'dotenv';
dotenv.config();
import { checkRateLimit } from './rateLimit.js';
import { createSignal, getSignals } from './signals.js';



const app = Fastify({ logger: true });

// Auth middleware
app.addHook('onRequest', async (req, reply) => {
  if (req.url === '/healthz') return;
  const key = req.headers['x-api-key'];
  if (!key || key !== process.env.API_KEY) {
    reply.code(401).send({ error: 'Unauthorized' });
  }
});

app.get('/healthz', async () => ({ status: 'ok' }));

app.post('/v1/signals', async (req, reply) => {
  const { userId, type, payload } = req.body;
  if (!userId || !type) {
    return reply.code(400).send({ error: 'userId and type are required' });
  }

  const allowed = checkRateLimit(userId);
  if (!allowed) {
    return reply.code(429).send({ error: 'Rate limit exceeded' });
  }

  const idempotencyKey = req.headers['idempotency-key'] ?? null;

  try {
    const signal = await createSignal({ userId, type, payload, idempotencyKey });
    return reply.code(201).send(signal);
  } catch (err) {
    return reply.code(503).send({ error: 'Service temporarily unavailable' });
  }
});

app.get('/v1/signals', async (req, reply) => {
  const { userId, limit } = req.query;
  if (!userId) return reply.code(400).send({ error: 'userId required' });

  try {
    const signals = await getSignals({ userId, limit });
    return reply.send({ signals });
  } catch (err) {
    return reply.code(503).send({ error: 'Service temporarily unavailable' });
  }
});

app.listen({ port: parseInt(process.env.PORT ?? '8080'), host: '0.0.0.0' });