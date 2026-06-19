import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

const BASE = 'http://localhost:9091';
const API_KEY = 'k';
const ENV = { ...process.env, API_KEY, PORT: '9091', DATABASE_URL: './data/test_idem.db', DB_FAIL_RATE: '0' };

function startServer() {
  return spawn('node', ['src/server.js'], { env: ENV, stdio: 'pipe' });
}

/* ------------------------------------------------------------------ */
test('idempotency returns same resource for same key', async () => {
  const proc = startServer();
  await wait(1500);

  const idem = 'same-key-' + Date.now();

  const a = await postJson(`${BASE}/v1/signals`, {
    headers: { 'x-api-key': API_KEY, 'Idempotency-Key': idem },
    body: { userId: 'u1', type: 'note', payload: 'x' },
  });
  const b = await postJson(`${BASE}/v1/signals`, {
    headers: { 'x-api-key': API_KEY, 'Idempotency-Key': idem },
    body: { userId: 'u1', type: 'note', payload: 'x' },
  });

  assert.equal(a.id, b.id, 'same id for duplicate idempotency key');
  assert.equal(a.idempotencyKey, b.idempotencyKey);
  proc.kill();
});

/* ------------------------------------------------------------------ */
test('concurrent requests with same idempotency key produce no duplicates', async () => {
  const proc = startServer();
  await wait(1500);

  const idem = 'concurrent-key-' + Date.now();
  const body = { userId: 'u2', type: 'event', payload: 'dup-test' };

  // Fire 5 concurrent requests with the same idempotency key
  const promises = Array.from({ length: 5 }, () =>
    postJson(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': API_KEY, 'Idempotency-Key': idem },
      body,
    })
  );

  const results = await Promise.all(promises);

  // All responses must have the same id
  const ids = new Set(results.map((r) => r.id));
  assert.equal(ids.size, 1, `expected 1 unique id, got ${ids.size}: ${[...ids]}`);

  proc.kill();
});

/* ------------------------------------------------------------------ */
test('different idempotency keys create different records', async () => {
  const proc = startServer();
  await wait(1500);

  const a = await postJson(`${BASE}/v1/signals`, {
    headers: { 'x-api-key': API_KEY, 'Idempotency-Key': 'key-a-' + Date.now() },
    body: { userId: 'u3', type: 'note', payload: 'a' },
  });
  const b = await postJson(`${BASE}/v1/signals`, {
    headers: { 'x-api-key': API_KEY, 'Idempotency-Key': 'key-b-' + Date.now() },
    body: { userId: 'u3', type: 'note', payload: 'b' },
  });

  assert.notEqual(a.id, b.id, 'different keys should produce different ids');
  proc.kill();
});

/* ------------------------------------------------------------------ */
test('no idempotency key creates separate records each time', async () => {
  const proc = startServer();
  await wait(1500);

  const a = await postJson(`${BASE}/v1/signals`, {
    headers: { 'x-api-key': API_KEY },
    body: { userId: 'u4', type: 'note', payload: 'no-key-1' },
  });
  const b = await postJson(`${BASE}/v1/signals`, {
    headers: { 'x-api-key': API_KEY },
    body: { userId: 'u4', type: 'note', payload: 'no-key-2' },
  });

  assert.notEqual(a.id, b.id, 'no idempotency key should always create new records');
  proc.kill();
});

/* ------------------------------------------------------------------ */
/* helpers */

async function postJson(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
      },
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
