import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

test('idempotency returns same resource for same key', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9091' },
  });
  await wait(400);

  const base = 'http://localhost:9091';
  const idem = 'same-key';

  const a = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k', 'idempotency-key': idem },
    body: { userId: 'u1', type: 'note', payload: 'x' },
  });
  const b = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k', 'idempotency-key': idem },
    body: { userId: 'u1', type: 'note', payload: 'x' },
  });

  assert.equal(a.id, b.id);
  assert.equal(a.idempotencyKey, b.idempotencyKey);
  proc.kill();
});

test('idempotency is safe under concurrent requests with same key', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9093', RATE_LIMIT_PER_MIN: '50' },
  });
  await wait(400);

  const base = 'http://localhost:9093';
  const idem = 'concurrent-key';

  // Fire 5 concurrent requests with the same idempotency key
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      postJson(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k', 'idempotency-key': idem },
        body: { userId: 'u2', type: 'note', payload: 'concurrent' },
      })
    )
  );

  // All responses must have the same id — only one record created
  const ids = results.map((r) => r.id);
  assert.ok(
    ids.every((id) => id === ids[0]),
    `Expected all ids to be equal, got: ${JSON.stringify(ids)}`
  );

  // Verify idempotency key is consistent
  const keys = results.map((r) => r.idempotencyKey);
  assert.ok(
    keys.every((k) => k === idem),
    `Expected all idempotencyKey to be "${idem}", got: ${JSON.stringify(keys)}`
  );

  proc.kill();
});

test('idempotency survives DB transient failures with retry', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: {
      ...process.env,
      API_KEY: 'k',
      PORT: '9094',
      RATE_LIMIT_PER_MIN: '50',
      DB_FAIL_RATE: '0.4', // 40% failure rate — retry logic must handle this
    },
  });
  await wait(400);

  const base = 'http://localhost:9094';
  const idem = 'retry-key';

  let response = null;
  // Retry at test level too — with high DB_FAIL_RATE even retried requests may fail
  for (let attempt = 0; attempt < 5; attempt++) {
    response = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'idempotency-key': idem },
      body: { userId: 'u3', type: 'note', payload: 'retry-test' },
    });
    if (response.id) break;
    await wait(200);
  }

  assert.ok(response && response.id, `Expected a valid signal, got: ${JSON.stringify(response)}`);

  // Second request with same key must return same record
  const second = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k', 'idempotency-key': idem },
    body: { userId: 'u3', type: 'note', payload: 'retry-test' },
  });

  assert.equal(second.id, response.id);
  proc.kill();
});

async function postJson(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        let chunks = '';
        res.on('data', (d) => (chunks += d));
        res.on('end', () => resolve(JSON.parse(chunks || '{}')));
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}
