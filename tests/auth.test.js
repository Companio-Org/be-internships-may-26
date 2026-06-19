import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../src/server.js';

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('auth', () => {
  it('no X-API-Key header returns 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/signals',
      payload: { userId: 'u1', type: 'click', payload: {} },
    });
    expect(res.statusCode).toBe(401);
  });

  it('invalid X-API-Key header returns 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/signals',
      headers: { 'x-api-key': 'bad-key' },
      payload: { userId: 'u1', type: 'click', payload: {} },
    });
    expect(res.statusCode).toBe(401);
  });

  it('valid X-API-Key header returns non-401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/signals',
      headers: { 'x-api-key': 'test-key-1' },
      payload: { userId: 'auth-valid-' + Date.now(), type: 'click', payload: {} },
    });
    expect(res.statusCode).not.toBe(401);
  });
});
