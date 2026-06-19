import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../src/server.js';

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('get-signals', () => {
  it('GET without userId returns 400', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/signals',
      headers: { 'x-api-key': 'test-key-1' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('POST then GET returns the signal', async () => {
    const userId = 'get-test-' + Date.now();
    const postRes = await app.inject({
      method: 'POST',
      url: '/v1/signals',
      headers: { 'x-api-key': 'test-key-1' },
      payload: { userId, type: 'click', payload: { page: 'home' } },
    });
    expect(postRes.statusCode).toBe(201);
    const created = JSON.parse(postRes.body);

    const getRes = await app.inject({
      method: 'GET',
      url: '/v1/signals?userId=' + userId + '&limit=10',
      headers: { 'x-api-key': 'test-key-1' },
    });
    expect(getRes.statusCode).toBe(200);
    const body = JSON.parse(getRes.body);
    expect(body.signals.length).toBeGreaterThanOrEqual(1);
    expect(body.signals.some(s => s.id === created.id)).toBe(true);
  });

  it('limit param caps results', async () => {
    const userId = 'limit-test-' + Date.now();
    for (let i = 0; i < 3; i++) {
      await app.inject({
        method: 'POST',
        url: '/v1/signals',
        headers: { 'x-api-key': 'test-key-1' },
        payload: { userId, type: 'click', payload: { n: i } },
      });
    }

    const getRes = await app.inject({
      method: 'GET',
      url: '/v1/signals?userId=' + userId + '&limit=2',
      headers: { 'x-api-key': 'test-key-1' },
    });
    const body = JSON.parse(getRes.body);
    expect(body.signals.length).toBe(2);
  });
});
