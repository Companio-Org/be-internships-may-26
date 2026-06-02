import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

let portCounter = 9100;
function nextPort() { return portCounter++; }

function startServer(port, env = {}) {
  return spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: String(port), RATE_LIMIT_PER_MIN: '100', ...env },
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

async function getJson(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', headers }, (res) => {
      let chunks = '';
      res.on('data', d => chunks += d);
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(chunks || '{}') }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('retry: handles transient DB failures', async () => {
  const port = nextPort();
  const proc = startServer(port, { DB_FAIL_RATE: '0.3' });
  await waitForServer(port);
  try {
    const r = await postJson(`http://localhost:${port}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: `retry-${Date.now()}`, type: 'note', payload: 'test' },
    });
    // should either succeed or gracefully fail, never crash
    assert.ok([200, 503].includes(r.status));
  } finally {
    await killServer(proc);
  }
});

test('retry: 503 when DB is totally down', async () => {
  const port = nextPort();
  const proc = startServer(port, { DB_FAIL_RATE: '1.0' });
  await waitForServer(port);
  try {
    const r = await postJson(`http://localhost:${port}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: `fail-${Date.now()}`, type: 'note', payload: 'nope' },
    });
    assert.equal(r.status, 503);
  } finally {
    await killServer(proc);
  }
});

test('healthz works', async () => {
  const port = nextPort();
  const proc = startServer(port);
  await waitForServer(port);
  try {
    const r = await getJson(`http://localhost:${port}/healthz`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true });
  } finally {
    await killServer(proc);
  }
});

test('healthz skips auth', async () => {
  const port = nextPort();
  const proc = startServer(port);
  await waitForServer(port);
  try {
    const r = await getJson(`http://localhost:${port}/healthz`);
    assert.equal(r.status, 200);
  } finally {
    await killServer(proc);
  }
});

test('401 without api key', async () => {
  const port = nextPort();
  const proc = startServer(port);
  await waitForServer(port);
  try {
    const r = await postJson(`http://localhost:${port}/v1/signals`, {
      headers: {},
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });
    assert.equal(r.status, 401);
  } finally {
    await killServer(proc);
  }
});

test('401 with wrong api key', async () => {
  const port = nextPort();
  const proc = startServer(port);
  await waitForServer(port);
  try {
    const r = await postJson(`http://localhost:${port}/v1/signals`, {
      headers: { 'x-api-key': 'wrong' },
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });
    assert.equal(r.status, 401);
  } finally {
    await killServer(proc);
  }
});

test('400 on missing fields', async () => {
  const port = nextPort();
  const proc = startServer(port);
  await waitForServer(port);
  try {
    const r = await postJson(`http://localhost:${port}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1' },
    });
    assert.equal(r.status, 400);
  } finally {
    await killServer(proc);
  }
});

test('GET returns inserted signals', async () => {
  const port = nextPort();
  const proc = startServer(port);
  await waitForServer(port);
  try {
    const uid = `get-${Date.now()}`;
    await postJson(`http://localhost:${port}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: uid, type: 'note', payload: 'hello' },
    });
    const r = await getJson(`http://localhost:${port}/v1/signals?userId=${uid}&limit=10`, { 'x-api-key': 'k' });
    assert.equal(r.status, 200);
    assert.ok(r.body.items.length >= 1);
    assert.equal(r.body.items[0].userId, uid);
  } finally {
    await killServer(proc);
  }
});
