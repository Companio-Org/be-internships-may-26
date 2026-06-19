import test from 'node:test';
import assert from 'node:assert/strict';
import { getJson, postJson, startServer } from './helpers.js';

test('idempotency returns same resource for same key', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '20' });
  const idem = 'same-key';

  const a = await postJson(`${base}/v1/signals`, {
    headers: { 'Idempotency-Key': idem },
    body: { userId: 'u1', type: 'note', payload: 'x' },
  });
  const b = await postJson(`${base}/v1/signals`, {
    headers: { 'Idempotency-Key': idem },
    body: { userId: 'u1', type: 'note', payload: 'changed' },
  });

  assert.equal(a.status, 201);
  assert.equal(b.status, 200);
  assert.equal(a.body.id, b.body.id);
  assert.equal(a.body.idempotencyKey, b.body.idempotencyKey);
  assert.equal(b.body.payload, 'x');
});

test('parallel duplicate idempotency requests create one signal', async (t) => {
  const { base } = await startServer(t, { RATE_LIMIT_PER_MIN: '50' });
  const requests = Array.from({ length: 20 }, (_, index) => postJson(`${base}/v1/signals`, {
    headers: { 'Idempotency-Key': 'parallel-key' },
    body: { userId: 'u2', type: 'note', payload: String(index) },
  }));

  const responses = await Promise.all(requests);
  const ids = new Set(responses.map((res) => res.body.id));
  assert.equal(responses.filter((res) => res.status === 201).length, 1);
  assert.equal(responses.filter((res) => res.status === 200).length, 19);
  assert.equal(ids.size, 1);

  const listed = await getJson(`${base}/v1/signals?userId=u2&limit=100`);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.items.length, 1);
});

test('transient DB failure retries can recover without duplicate writes', async (t) => {
  const { base } = await startServer(t, {
    RATE_LIMIT_PER_MIN: '20',
    DB_FAIL_SEQUENCE: '1,0,1,0',
  });

  const created = await postJson(`${base}/v1/signals`, {
    headers: { 'Idempotency-Key': 'retry-key' },
    body: { userId: 'retry-user', type: 'note', payload: 'x' },
  });
  const repeated = await postJson(`${base}/v1/signals`, {
    headers: { 'Idempotency-Key': 'retry-key' },
    body: { userId: 'retry-user', type: 'note', payload: 'x' },
  });

  assert.equal(created.status, 201);
  assert.equal(repeated.status, 200);
  assert.equal(created.body.id, repeated.body.id);

  const listed = await getJson(`${base}/v1/signals?userId=retry-user&limit=100`);
  assert.equal(listed.body.items.length, 1);
});

test('exhausted DB retries return 503', async (t) => {
  const { base } = await startServer(t, {
    RATE_LIMIT_PER_MIN: '20',
    DB_FAIL_RATE: '1',
  });

  const res = await postJson(`${base}/v1/signals`, {
    headers: { 'Idempotency-Key': 'fail-key' },
    body: { userId: 'fail-user', type: 'note', payload: 'x' },
  });

  assert.equal(res.status, 503);
  assert.equal(res.body.error, 'db_unavailable');
});
