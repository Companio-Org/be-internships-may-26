import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

let portCounter = 9300;
function nextPort() { return portCounter++; }

function startServer(port, env = {}) {
  return spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: String(port), DB_FAIL_RATE: '0', ...env },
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

async function postStatus(url, { headers, body }) {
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

test('rate limit: allow 5 then reject 6th', async () => {
  const port = nextPort();
  const proc = startServer(port, { RATE_LIMIT_PER_MIN: '5' });
  await waitForServer(port);
  try {
    const base = `http://localhost:${port}`;
    const uid = `rl-base-${Date.now()}`;
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const r = await postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: uid, type: 'note', payload: String(i) },
      });
      statuses.push(r.status);
    }
    const counts = statuses.reduce((acc, c) => (acc[c] = (acc[c] || 0) + 1, acc), {});
    assert.ok(counts[200] >= 5);
    assert.ok(counts[429] >= 1);
  } finally {
    await killServer(proc);
  }
});

test('rate limit: all pass within limit', async () => {
  const port = nextPort();
  const proc = startServer(port, { RATE_LIMIT_PER_MIN: '5' });
  await waitForServer(port);
  try {
    const base = `http://localhost:${port}`;
    const uid = `rl-within-${Date.now()}`;
    const statuses = [];
    for (let i = 0; i < 5; i++) {
      const r = await postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: uid, type: 'note', payload: String(i) },
      });
      statuses.push(r.status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 200, 200]);
  } finally {
    await killServer(proc);
  }
});

test('rate limit: rejects past the cap', async () => {
  const port = nextPort();
  const proc = startServer(port, { RATE_LIMIT_PER_MIN: '3' });
  await waitForServer(port);
  try {
    const base = `http://localhost:${port}`;
    const uid = `rl-exceed-${Date.now()}`;
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const r = await postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: uid, type: 'note', payload: String(i) },
      });
      statuses.push(r.status);
    }
    assert.deepEqual(statuses.slice(0, 3), [200, 200, 200]);
    for (const s of statuses.slice(3)) assert.equal(s, 429);
  } finally {
    await killServer(proc);
  }
});

test('rate limit: users are independent', async () => {
  const port = nextPort();
  const proc = startServer(port, { RATE_LIMIT_PER_MIN: '2' });
  await waitForServer(port);
  try {
    const base = `http://localhost:${port}`;
    const uid1 = `rl-u1-${Date.now()}`;
    const uid2 = `rl-u2-${Date.now()}`;

    for (let i = 0; i < 2; i++) {
      const r = await postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: uid1, type: 'note', payload: String(i) },
      });
      assert.equal(r.status, 200);
    }

    // user2 should still work
    const r = await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: uid2, type: 'note', payload: 'test' },
    });
    assert.equal(r.status, 200);

    // user1 should be blocked now
    const r2 = await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: uid1, type: 'note', payload: 'over' },
    });
    assert.equal(r2.status, 429);
  } finally {
    await killServer(proc);
  }
});

test('rate limit: concurrent burst is correctly limited', async () => {
  const port = nextPort();
  const proc = startServer(port, { RATE_LIMIT_PER_MIN: '5' });
  await waitForServer(port);
  try {
    const base = `http://localhost:${port}`;
    const uid = `rl-burst-${Date.now()}`;

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        postStatus(`${base}/v1/signals`, {
          headers: { 'x-api-key': 'k', 'Idempotency-Key': `burst-${uid}-${i}` },
          body: { userId: uid, type: 'note', payload: String(i) },
        })
      )
    );
    const codes = results.map(r => r.status);
    assert.equal(codes.filter(c => c === 200).length, 5);
    assert.equal(codes.filter(c => c === 429).length, 5);
  } finally {
    await killServer(proc);
  }
});
