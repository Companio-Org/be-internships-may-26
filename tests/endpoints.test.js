import test from 'node:test';
import assert from 'node:assert/strict';
import { getJson, postJson, startServer } from './helpers.js';

test('plain successful POST without idempotency key returns 201', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '20' });

  const res = await postJson(`${base}/v1/signals`, {
    body: { userId: 'post-user', type: 'note', payload: 'created' },
  });

  assert.equal(res.status, 201);
  assert.equal(res.body.userId, 'post-user');
  assert.equal(res.body.type, 'note');
  assert.equal(res.body.payload, 'created');
  assert.equal(res.body.idempotencyKey, null);
});

test('GET filters by userId and respects limit', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '20' });

  await postJson(`${base}/v1/signals`, {
    body: { userId: 'filter-user', type: 'note', payload: 'first' },
  });
  await postJson(`${base}/v1/signals`, {
    body: { userId: 'other-user', type: 'note', payload: 'other' },
  });
  await postJson(`${base}/v1/signals`, {
    body: { userId: 'filter-user', type: 'note', payload: 'second' },
  });

  const res = await getJson(`${base}/v1/signals?userId=filter-user&limit=1`);

  assert.equal(res.status, 200);
  assert.equal(res.body.items.length, 1);
  assert.equal(res.body.items[0].userId, 'filter-user');
  assert.equal(res.body.items[0].payload, 'second');
});

test('GET negative limit falls back to safe default instead of unlimited SQLite limit', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '200' });

  for (let i = 0; i < 25; i += 1) {
    await postJson(`${base}/v1/signals`, {
      body: { userId: 'limit-user', type: 'note', payload: String(i) },
    });
  }

  const res = await getJson(`${base}/v1/signals?userId=limit-user&limit=-1`);

  assert.equal(res.status, 200);
  assert.equal(res.body.items.length, 20);
});

test('missing API key returns 401', async (t) => {
  const { base } = await startServer(t);

  const res = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': null },
    body: { userId: 'auth-user', type: 'note', payload: 'x' },
  });

  assert.equal(res.status, 401);
  assert.equal(res.body.error, 'unauthorized');
});

test('invalid API key returns 401', async (t) => {
  const { base } = await startServer(t);

  const res = await getJson(`${base}/v1/signals?userId=auth-user`, {
    headers: { 'x-api-key': 'wrong' },
  });

  assert.equal(res.status, 401);
  assert.equal(res.body.error, 'unauthorized');
});

test('invalid body returns 400', async (t) => {
  const { base } = await startServer(t);

  const res = await postJson(`${base}/v1/signals`, {
    body: { userId: 'body-user', type: 'note', payload: '' },
  });

  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_body');
});
