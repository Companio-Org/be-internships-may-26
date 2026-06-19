import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

test('idempotency returns same resource for same key', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9091', DATABASE_URL: './data/test-idem.db' },
    stdio: 'ignore'
  });
  await wait(500);

  try {
    const base = 'http://localhost:9091';
    const idem = 'same-key-' + Date.now();

    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'x' }
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'x' }
    });

    // Both responses should return the same signal (same id and key)
    assert.equal(a.id, b.id, 'Same idempotency key should return same resource id');
    assert.equal(a.idempotencyKey, b.idempotencyKey, 'Idempotency keys should match');
    assert.ok(a.id, 'Response should include an id');
  } finally {
    proc.kill();
    await wait(100);
  }
});

test('different idempotency keys create different resources', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9094', DATABASE_URL: './data/test-idem2.db' },
    stdio: 'ignore'
  });
  await wait(500);

  try {
    const base = 'http://localhost:9094';
    const ts = Date.now();

    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': `key-a-${ts}` },
      body: { userId: 'u1', type: 'note', payload: 'first' }
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': `key-b-${ts}` },
      body: { userId: 'u1', type: 'note', payload: 'second' }
    });

    // Different keys should create different resources
    assert.notEqual(a.id, b.id, 'Different idempotency keys should create different resources');
    assert.equal(a.payload, 'first');
    assert.equal(b.payload, 'second');
  } finally {
    proc.kill();
    await wait(100);
  }
});

test('requests without idempotency key always create new resources', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9095', DATABASE_URL: './data/test-idem3.db' },
    stdio: 'ignore'
  });
  await wait(500);

  try {
    const base = 'http://localhost:9095';

    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1', type: 'note', payload: 'one' }
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1', type: 'note', payload: 'two' }
    });

    // Without idempotency key, each request creates a new resource
    assert.notEqual(a.id, b.id, 'Without idem key, each request should create a new resource');
  } finally {
    proc.kill();
    await wait(100);
  }
});

async function postJson(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers }
    }, (res) => {
      let chunks = '';
      res.on('data', d => chunks += d);
      res.on('end', () => resolve(JSON.parse(chunks || '{}')));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}
