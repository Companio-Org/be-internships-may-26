import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

let portCounter = 9200;
function nextPort() { return portCounter++; }

function startServer(port) {
  return spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: String(port), RATE_LIMIT_PER_MIN: '100', DB_FAIL_RATE: '0' },
    stdio: 'pipe',
  });
}

async function killServer(proc) {
  proc.kill();
  await wait(200);
}

async function waitForServer(port) {
  for (let i = 0; i < 20; i++) {
    try {
      await new Promise((resolve, reject) => {
        const req = http.get(`http://localhost:${port}/healthz`, (res) => {
          res.resume();
          resolve();
        });
        req.on('error', reject);
      });
      return;
    } catch {
      await wait(50);
    }
  }
  throw new Error('server start timeout');
}

async function postJson(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
    }, (res) => {
      let chunks = '';
      res.on('data', d => chunks += d);
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(chunks || '{}') }));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

test('idempotency returns same resource for same key', async () => {
  const port = nextPort();
  const proc = startServer(port);
  await waitForServer(port);
  try {
    const base = `http://localhost:${port}`;
    const idem = `idem-same-${Date.now()}`;
    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.body.id, b.body.id);
    assert.equal(a.body.idempotencyKey, b.body.idempotencyKey);
  } finally {
    await killServer(proc);
  }
});

test('different idempotency keys create different signals', async () => {
  const port = nextPort();
  const proc = startServer(port);
  await waitForServer(port);
  try {
    const base = `http://localhost:${port}`;
    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': `key-a-${Date.now()}` },
      body: { userId: 'u1', type: 'note', payload: 'a' },
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': `key-b-${Date.now()}` },
      body: { userId: 'u1', type: 'note', payload: 'b' },
    });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.notEqual(a.body.id, b.body.id);
  } finally {
    await killServer(proc);
  }
});

test('concurrent requests with same idempotency key return same id', async () => {
  const port = nextPort();
  const proc = startServer(port);
  await waitForServer(port);
  try {
    const base = `http://localhost:${port}`;
    const idem = `concurrent-${Date.now()}`;
    const body = { userId: 'u-concurrent', type: 'alert', payload: 'dup' };

    // blast 10 at once
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        postJson(`${base}/v1/signals`, {
          headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
          body,
        })
      )
    );

    for (const r of results) assert.equal(r.status, 200);

    const ids = new Set(results.map(r => r.body.id));
    assert.equal(ids.size, 1, `should be 1 unique id, got ${ids.size}`);
  } finally {
    await killServer(proc);
  }
});
