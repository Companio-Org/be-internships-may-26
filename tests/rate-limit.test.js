import test from 'node:test';
import assert from 'node:assert/strict';
import { postJson, startServer } from './helpers.js';

test('rate limit allows configured count and rejects the next request', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '5' });

  const statuses = [];
  for (let i = 0; i < 6; i += 1) {
    const res = await postJson(`${base}/v1/signals`, {
      body: { userId: 'u1', type: 'note', payload: String(i) },
    });
    statuses.push(res.status);
  }

  assert.equal(statuses.filter((status) => status === 201).length, 5);
  assert.equal(statuses.filter((status) => status === 429).length, 1);
});

test('429 includes Retry-After header', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '1' });

  await postJson(`${base}/v1/signals`, {
    body: { userId: 'retry-after-user', type: 'note', payload: 'first' },
  });
  const limited = await postJson(`${base}/v1/signals`, {
    body: { userId: 'retry-after-user', type: 'note', payload: 'second' },
  });

  assert.equal(limited.status, 429);
  assert.match(limited.headers['retry-after'], /^[1-9][0-9]*$/);
});

test('parallel burst cannot exceed the configured rate limit', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '5' });

  const requests = Array.from({ length: 20 }, (_, index) => postJson(`${base}/v1/signals`, {
    body: { userId: 'burst-user', type: 'note', payload: String(index) },
  }));
  const responses = await Promise.all(requests);
  const statuses = responses.map((res) => res.status);

  assert.equal(statuses.filter((status) => status === 201).length, 5);
  assert.equal(statuses.filter((status) => status === 429).length, 15);
});
