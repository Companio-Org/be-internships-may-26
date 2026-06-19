import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

const PORT = 9091;
const BASE = `http://localhost:${PORT}`;
const ENV = { ...process.env, API_KEY: 'k', PORT: String(PORT), DATABASE_URL: './data/test-idem.db', DB_FAIL_RATE: '0' };

function startServer() {
  return spawn('node', ['src/server.js'], { env: ENV, stdio: 'pipe' });
}

test('idempotency returns same resource for same key', async () => {
  const proc = startServer();
  await wait(500);

  try {
    const idem = `same-key-${Date.now()}`;
    const a = await postJson(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });
    const b = await postJson(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });

    assert.equal(a.id, b.id, 'Same idempotency key should return same id');
    assert.equal(a.idempotencyKey, b.idempotencyKey);
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('concurrent duplicate requests create only one record', async () => {
  const proc = startServer();
  await wait(500);

  try {
    const idem = `concurrent-key-${Date.now()}`;
    const body = { userId: 'u-concurrent', type: 'event', payload: 'dup-test' };
    const headers = { 'x-api-key': 'k', 'Idempotency-Key': idem };

    // Fire 5 parallel requests with the same idempotency key
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        postJson(`${BASE}/v1/signals`, { headers, body })
      )
    );

    // All should return the same id
    const ids = results.map((r) => r.id);
    const uniqueIds = [...new Set(ids)];
    assert.equal(uniqueIds.length, 1, `Expected 1 unique id, got ${uniqueIds.length}: ${JSON.stringify(ids)}`);
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('different idempotency keys create separate records', async () => {
  const proc = startServer();
  await wait(500);

  try {
    const a = await postJson(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': `key-a-${Date.now()}` },
      body: { userId: 'u2', type: 'note', payload: 'a' },
    });
    const b = await postJson(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': `key-b-${Date.now()}` },
      body: { userId: 'u2', type: 'note', payload: 'b' },
    });

    assert.notEqual(a.id, b.id, 'Different keys should create different records');
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('no idempotency key creates new record each time', async () => {
  const proc = startServer();
  await wait(500);

  try {
    const a = await postJson(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u3', type: 'note', payload: 'no-idem-1' },
    });
    const b = await postJson(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u3', type: 'note', payload: 'no-idem-2' },
    });

    assert.notEqual(a.id, b.id, 'Without idempotency key each request should create a new record');
  } finally {
    proc.kill();
    await wait(200);
  }
});

// ── Helpers ──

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
