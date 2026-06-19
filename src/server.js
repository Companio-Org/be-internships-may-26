import Fastify from 'fastify';
import dotenv from 'dotenv';
import swagger from '@fastify/swagger';
import swaggerUI from '@fastify/swagger-ui';
import { postSignal, getSignals } from './signals.js';

dotenv.config();
const API_KEY = process.env.API_KEY || 'change-me';
const PORT = Number(process.env.PORT || 8080);

const app = Fastify({ logger: { level: 'info' } });

// Register Swagger
await app.register(swagger, {
  openapi: {
    info: {
      title: 'Signals API',
      description: 'API for processing signals',
      version: '0.1.0'
    },
    components: {
      securitySchemes: {
        apiKey: {
          type: 'apiKey',
          name: 'x-api-key',
          in: 'header'
        }
      }
    }
  }
});

// Register Swagger UI
await app.register(swaggerUI, {
  routePrefix: '/docs',
  uiConfig: {
    docExpansion: 'full',
    deepLinking: false
  }
});

app.addHook('onRequest', async (req, reply) => {
  if (req.url === '/healthz' || req.url.startsWith('/docs')) return;
  const key = req.headers['x-api-key'];
  if (!key || key !== API_KEY) {
    reply.code(401).send({ error: 'unauthorized' });
  }
});

app.get('/healthz', async () => ({ ok: true }));

// Validation schema for POST /v1/signals
const postSignalSchema = {
  schema: {
    description: 'Post a new signal',
    tags: ['Signals'],
    security: [{ apiKey: [] }],
    body: {
      type: 'object',
      required: ['userId', 'type', 'payload'],
      properties: {
        userId: { type: 'string' },
        type: { type: 'string' },
        payload: { type: 'string' }
      }
    },
    headers: {
      type: 'object',
      properties: {
        'idempotency-key': { type: 'string' },
        'x-api-key': { type: 'string' }
      },
      required: ['x-api-key']
    },
    response: {
      200: {
        type: 'object',
        properties: {
          id: { type: 'number' },
          userId: { type: 'string' },
          type: { type: 'string' },
          payload: { type: 'string' },
          idempotencyKey: { type: 'string', nullable: true },
          createdAt: { type: 'number' }
        }
      }
    }
  }
};

app.post('/v1/signals', postSignalSchema, postSignal);

const getSignalSchema = {
  schema: {
    description: 'Get signals by userId',
    tags: ['Signals'],
    security: [{ apiKey: [] }],
    querystring: {
      type: 'object',
      required: ['userId'],
      properties: {
        userId: { type: 'string' },
        limit: { type: 'number' }
      }
    },
    headers: {
      type: 'object',
      properties: {
        'x-api-key': { type: 'string' }
      },
      required: ['x-api-key']
    }
  }
};

app.get('/v1/signals', getSignalSchema, getSignals);

// Graceful Shutdown implementation
const closeGracefully = async (signal) => {
  app.log.info(`Received signal to terminate: ${signal}`);
  try {
    await app.close();
    process.exit(0);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};

process.on('SIGINT', closeGracefully);
process.on('SIGTERM', closeGracefully);

app.listen({ host: '0.0.0.0', port: PORT }).catch((e) => {
  app.log.error(e);
  process.exit(1);
});
