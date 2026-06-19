import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../src/server.js';

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('healthz', () => {
  it('returns 200 without auth header', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/healthz',
    });
    expect(res.statusCode).toBe(200);
  });

  it('response body contains status and timestamp', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/healthz',
    });
    const body = JSON.parse(res.body);
    expect(body.status).toBe('ok');
    expect(body.timestamp).toBeDefined();
    expect(typeof body.timestamp).toBe('number');
  });
});
