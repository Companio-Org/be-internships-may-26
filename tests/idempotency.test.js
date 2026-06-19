import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

// ── helpers ───────────────────────────────────────────────────────────────────

async function postJson(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        let chunks = '';
        res.on('data', (d) => (chunks += d));
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(chunks || '{}') }));
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function getJson(url, { headers }) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', headers }, (res) => {
      let chunks = '';
      res.on('data', (d) => (chunks += d));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(chunks || '{}') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function spawnServer(port, extraEnv = {}) {
  return spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'testkey', PORT: String(port), DATABASE_URL: `./data/test-idem-${port}.db`, ...extraEnv },
    cwd: process.cwd(),
  });
}

// ── tests ─────────────────────────────────────────────────────────────────────

test('1. same Idempotency-Key returns the same resource', async () => {
  const proc = spawnServer(9091);
  await wait(400);
  const base = `http://localhost:9091`;
  const idem = 'idem-test-1';

  const a = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'testkey', 'idempotency-key': idem },
    body: { userId: 'u1', type: 'note', payload: 'hello' },
  });
  const b = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'testkey', 'idempotency-key': idem },
    body: { userId: 'u1', type: 'note', payload: 'hello' },
  });

  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.body.id, b.body.id, 'both responses must have same id');
  assert.equal(a.body.idempotencyKey, b.body.idempotencyKey, 'both must have same idempotencyKey');
  proc.kill();
});

test('2. concurrent requests with same Idempotency-Key produce exactly 1 DB row', async () => {
  const proc = spawnServer(9093);
  await wait(400);
  const base = `http://localhost:9093`;
  const idem = 'idem-concurrent-key';

  // Fire 10 parallel POSTs with the same idempotency key
  const requests = Array.from({ length: 10 }, () =>
    postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'testkey', 'idempotency-key': idem },
      body: { userId: 'u-conc', type: 'note', payload: 'parallel' },
    })
  );
  const results = await Promise.all(requests);

  // All must succeed
  for (const r of results) {
    assert.equal(r.status, 200, `Expected 200, got ${r.status}`);
  }

  // All must return the same id
  const ids = results.map((r) => r.body.id);
  assert.ok(ids.every((id) => id === ids[0]), `All ids must be equal, got: ${ids}`);

  // Verify exactly 1 row in DB via the list endpoint
  const list = await getJson(`${base}/v1/signals?userId=u-conc&limit=100`, {
    headers: { 'x-api-key': 'testkey' },
  });
  const matching = list.body.items.filter((s) => s.idempotencyKey === idem);
  assert.equal(matching.length, 1, `Expected exactly 1 DB row, got ${matching.length}`);

  proc.kill();
});

test('3. different Idempotency-Keys produce different resources', async () => {
  const proc = spawnServer(9094);
  await wait(400);
  const base = `http://localhost:9094`;

  const a = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'testkey', 'idempotency-key': 'key-A' },
    body: { userId: 'u2', type: 'note', payload: 'first' },
  });
  const b = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'testkey', 'idempotency-key': 'key-B' },
    body: { userId: 'u2', type: 'note', payload: 'second' },
  });

  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.notEqual(a.body.id, b.body.id, 'different keys must produce different ids');

  proc.kill();
});

test('4. no Idempotency-Key always inserts a new row', async () => {
  const proc = spawnServer(9095);
  await wait(400);
  const base = `http://localhost:9095`;

  const a = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'testkey' },
    body: { userId: 'u3', type: 'note', payload: 'dup' },
  });
  const b = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'testkey' },
    body: { userId: 'u3', type: 'note', payload: 'dup' },
  });

  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.notEqual(a.body.id, b.body.id, 'identical bodies without idempotency key must produce different ids');

  proc.kill();
});

test('5. idempotent replay does not consume rate-limit tokens', async () => {
  // Rate limit is 3 to make this test fast
  const proc = spawnServer(9096, { RATE_LIMIT_PER_MIN: '3' });
  await wait(400);
  const base = `http://localhost:9096`;
  const idem = 'replay-rate-test';

  // First POST — creates the signal (consumes 1 token)
  const first = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'testkey', 'idempotency-key': idem },
    body: { userId: 'u4', type: 'note', payload: 'x' },
  });
  assert.equal(first.status, 200);

  // 10 replays — none should be 429 (replays bypass rate limiter)
  for (let i = 0; i < 10; i++) {
    const r = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'testkey', 'idempotency-key': idem },
      body: { userId: 'u4', type: 'note', payload: 'x' },
    });
    assert.equal(r.status, 200, `Replay ${i + 1} should be 200, got ${r.status}`);
    assert.equal(r.body.id, first.body.id, `Replay ${i + 1} must return same id`);
  }

  proc.kill();
});
