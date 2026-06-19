import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

// --- helpers ---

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
  const dbFile = path.resolve(`./data/test-${port}-${Date.now()}.db`);
  const proc = spawn('node', ['src/server.js'], {
    env: {
      ...process.env,
      API_KEY: 'test-key',
      PORT: String(port),
      DATABASE_URL: dbFile,
      RATE_LIMIT_PER_MIN: '100',
      LOG_LEVEL: 'error',
      ...extraEnv,
    },
    stdio: 'pipe',
  });
  proc._dbFile = dbFile;
  return proc;
}

function cleanup(proc) {
  try { proc.kill(); } catch (_) {}
  if (!proc._dbFile) return;
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(proc._dbFile + suffix); } catch (_) {}
  }
}

async function waitForServer(port, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await getJson(`http://localhost:${port}/healthz`, { headers: {} });
      if (res.status === 200) return;
    } catch (_) {}
    await wait(100);
  }
  throw new Error(`Server on port ${port} did not start within ${timeoutMs}ms`);
}

// --- idempotency ---

test('idempotency: same key returns same resource', async () => {
  const port = 9101;
  const proc = spawnServer(port);
  try {
    await waitForServer(port);
    const base = `http://localhost:${port}`;
    const idem = `idem-${randomUUID()}`;

    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'test-key', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'hello' },
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'test-key', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'hello' },
    });

    assert.equal(a.status, 201);
    assert.equal(b.status, 200);
    assert.equal(a.body.id, b.body.id);
    assert.equal(a.body.idempotencyKey, idem);
  } finally { cleanup(proc); }
});

test('idempotency: concurrent same-key requests produce one resource', async () => {
  const port = 9102;
  const proc = spawnServer(port);
  try {
    await waitForServer(port);
    const base = `http://localhost:${port}`;
    const idem = `conc-${randomUUID()}`;
    const n = 10;

    const results = await Promise.all(
      Array.from({ length: n }, () =>
        postJson(`${base}/v1/signals`, {
          headers: { 'x-api-key': 'test-key', 'Idempotency-Key': idem },
          body: { userId: 'u1', type: 'note', payload: 'concurrent' },
        })
      )
    );

    const ok = results.filter((r) => r.status === 200 || r.status === 201);
    assert.equal(ok.length, n);
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal(new Set(ok.map((r) => r.body.id)).size, 1);

    // verify DB has exactly one row
    const get = await getJson(`${base}/v1/signals?userId=u1&limit=100`, {
      headers: { 'x-api-key': 'test-key' },
    });
    assert.equal(get.body.items.filter((s) => s.idempotencyKey === idem).length, 1);
  } finally { cleanup(proc); }
});

test('idempotency: different keys create different resources', async () => {
  const port = 9103;
  const proc = spawnServer(port);
  try {
    await waitForServer(port);
    const base = `http://localhost:${port}`;

    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'test-key', 'Idempotency-Key': `k-${randomUUID()}` },
      body: { userId: 'u1', type: 'note', payload: 'first' },
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'test-key', 'Idempotency-Key': `k-${randomUUID()}` },
      body: { userId: 'u1', type: 'note', payload: 'second' },
    });

    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.notEqual(a.body.id, b.body.id);
  } finally { cleanup(proc); }
});

test('idempotency: no key creates new resource each time', async () => {
  const port = 9104;
  const proc = spawnServer(port);
  try {
    await waitForServer(port);
    const base = `http://localhost:${port}`;

    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'test-key' },
      body: { userId: 'u1', type: 'note', payload: 'first' },
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'test-key' },
      body: { userId: 'u1', type: 'note', payload: 'second' },
    });

    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.notEqual(a.body.id, b.body.id);
  } finally { cleanup(proc); }
});

test('idempotency: survives process restart', async () => {
  const port = 9105;
  const dbFile = path.resolve(`./data/test-restart-${Date.now()}.db`);
  const idem = `restart-${randomUUID()}`;
  const serverEnv = {
    ...process.env, API_KEY: 'test-key', PORT: String(port),
    DATABASE_URL: dbFile, RATE_LIMIT_PER_MIN: '100', LOG_LEVEL: 'error',
  };

  let proc = spawn('node', ['src/server.js'], { env: serverEnv, stdio: 'pipe' });
  try {
    await waitForServer(port);
    const base = `http://localhost:${port}`;

    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'test-key', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'persistent' },
    });
    assert.equal(a.status, 201);

    proc.kill();
    await wait(500);

    // restart with same DB
    proc = spawn('node', ['src/server.js'], { env: serverEnv, stdio: 'pipe' });
    await waitForServer(port);

    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'test-key', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'persistent' },
    });

    assert.equal(b.status, 200);
    assert.equal(a.body.id, b.body.id);
  } finally {
    try { proc.kill(); } catch (_) {}
    for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbFile + s); } catch (_) {} }
  }
});

// --- rate limiting ---

test('rate limiting: concurrent burst allows exactly N', async () => {
  const port = 9106;
  const limit = 5;
  const proc = spawnServer(port, { RATE_LIMIT_PER_MIN: String(limit) });
  try {
    await waitForServer(port);
    const base = `http://localhost:${port}`;
    const burst = 15;

    const results = await Promise.all(
      Array.from({ length: burst }, (_, i) =>
        postJson(`${base}/v1/signals`, {
          headers: { 'x-api-key': 'test-key' },
          body: { userId: 'burst-user', type: 'note', payload: `burst-${i}` },
        })
      )
    );

    assert.equal(results.filter((r) => r.status === 200 || r.status === 201).length, limit);
    assert.equal(results.filter((r) => r.status === 429).length, burst - limit);
  } finally { cleanup(proc); }
});

test('rate limiting: per-user isolation', async () => {
  const port = 9107;
  const proc = spawnServer(port, { RATE_LIMIT_PER_MIN: '3' });
  try {
    await waitForServer(port);
    const base = `http://localhost:${port}`;

    for (let i = 0; i < 3; i++) {
      await postJson(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'test-key' },
        body: { userId: 'user-a', type: 'note', payload: `${i}` },
      });
    }

    const denied = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'test-key' },
      body: { userId: 'user-a', type: 'note', payload: 'denied' },
    });
    assert.equal(denied.status, 429);

    const allowed = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'test-key' },
      body: { userId: 'user-b', type: 'note', payload: 'allowed' },
    });
    assert.equal(allowed.status, 201);
  } finally { cleanup(proc); }
});

// --- transient DB failures ---

test('transient failures: retries succeed, no duplicates', async () => {
  const port = 9108;
  const proc = spawnServer(port, { DB_FAIL_RATE: '0.3' });
  try {
    await waitForServer(port);
    const base = `http://localhost:${port}`;
    const results = [];

    for (let i = 0; i < 10; i++) {
      const res = await postJson(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'test-key', 'Idempotency-Key': `retry-${randomUUID()}` },
        body: { userId: 'retry-user', type: 'note', payload: `item-${i}` },
      });
      results.push(res);
    }

    const ok = results.filter((r) => r.status === 201);
    assert.ok(ok.length >= 8, `expected >=8 successes, got ${ok.length}`);
    assert.equal(new Set(ok.map((r) => r.body.id)).size, ok.length, 'no duplicate IDs');
  } finally { cleanup(proc); }
});

test('transient failures + idempotency: concurrent same-key under failures', async () => {
  const port = 9109;
  const proc = spawnServer(port, { DB_FAIL_RATE: '0.2' });
  try {
    await waitForServer(port);
    const base = `http://localhost:${port}`;
    const idem = `fail-${randomUUID()}`;

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        postJson(`${base}/v1/signals`, {
          headers: { 'x-api-key': 'test-key', 'Idempotency-Key': idem },
          body: { userId: 'fail-user', type: 'note', payload: 'fail-test' },
        })
      )
    );

    const ok = results.filter((r) => r.status === 200 || r.status === 201);
    if (ok.length > 0) {
      assert.equal(new Set(ok.map((r) => r.body.id)).size, 1, 'all successes share same id');
    }
  } finally { cleanup(proc); }
});

// --- GET + validation ---

test('GET /v1/signals returns items', async () => {
  const port = 9110;
  const proc = spawnServer(port);
  try {
    await waitForServer(port);
    const base = `http://localhost:${port}`;

    for (let i = 0; i < 3; i++) {
      await postJson(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'test-key' },
        body: { userId: 'getter', type: 'note', payload: `item-${i}` },
      });
    }

    const res = await getJson(`${base}/v1/signals?userId=getter&limit=10`, {
      headers: { 'x-api-key': 'test-key' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.items.length, 3);
    assert.ok(res.body.items[0].createdAt >= res.body.items[1].createdAt);
  } finally { cleanup(proc); }
});

test('POST returns 400 for invalid body', async () => {
  const port = 9111;
  const proc = spawnServer(port);
  try {
    await waitForServer(port);
    const res = await postJson(`http://localhost:${port}/v1/signals`, {
      headers: { 'x-api-key': 'test-key' },
      body: { userId: 'u1' },
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'invalid_body');
  } finally { cleanup(proc); }
});

test('POST returns 401 for missing API key', async () => {
  const port = 9112;
  const proc = spawnServer(port);
  try {
    await waitForServer(port);
    const res = await postJson(`http://localhost:${port}/v1/signals`, {
      headers: {},
      body: { userId: 'u1', type: 'note', payload: 'test' },
    });
    assert.equal(res.status, 401);
  } finally { cleanup(proc); }
});
