import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import app from '../src/server.js';

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('retry', () => {
  afterEach(() => {
    process.env.DB_FAIL_RATE = '0';
  });

  it('DB_FAIL_RATE=0 succeeds', async () => {
    process.env.DB_FAIL_RATE = '0';
    const res = await app.inject({
      method: 'POST',
      url: '/v1/signals',
      headers: { 'x-api-key': 'test-key-1' },
      payload: { userId: 'retry-ok-' + Date.now(), type: 'click', payload: {} },
    });
    expect(res.statusCode).toBe(201);
  });

  it('DB_FAIL_RATE=1 returns 503', async () => {
    process.env.DB_FAIL_RATE = '1';
    const res = await app.inject({
      method: 'POST',
      url: '/v1/signals',
      headers: { 'x-api-key': 'test-key-1' },
      payload: { userId: 'retry-fail-' + Date.now(), type: 'click', payload: {} },
    });
    expect(res.statusCode).toBe(503);
  });
});
