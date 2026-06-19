import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

const PORT = 9094;
const BASE = `http://localhost:${PORT}`;
const ENV = { ...process.env, API_KEY: 'k', PORT: String(PORT), DATABASE_URL: './data/test-api.db', DB_FAIL_RATE: '0' };

function startServer() {
  return spawn('node', ['src/server.js'], { env: ENV, stdio: 'pipe' });
}

test('GET /healthz returns 200', async () => {
  const proc = startServer();
  await wait(500);

  try {
    const { status, body } = await getFull(`${BASE}/healthz`, {});
    assert.equal(status, 200);
    assert.equal(body.ok, true);
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('POST /v1/signals without API key returns 401', async () => {
  const proc = startServer();
  await wait(500);

  try {
    const { status, body } = await postFull(`${BASE}/v1/signals`, {
      headers: {},
      body: { userId: 'u1', type: 'note', payload: 'test' },
    });
    assert.equal(status, 401);
    assert.equal(body.error, 'unauthorized');
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('POST /v1/signals with wrong API key returns 401', async () => {
  const proc = startServer();
  await wait(500);

  try {
    const { status, body } = await postFull(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'wrong-key' },
      body: { userId: 'u1', type: 'note', payload: 'test' },
    });
    assert.equal(status, 401);
    assert.equal(body.error, 'unauthorized');
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('POST /v1/signals with missing body fields returns 400', async () => {
  const proc = startServer();
  await wait(500);

  try {
    // Missing type
    const r1 = await postFull(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1', payload: 'test' },
    });
    assert.equal(r1.status, 400);
    assert.equal(r1.body.error, 'invalid_body');

    // Missing userId
    const r2 = await postFull(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { type: 'note', payload: 'test' },
    });
    assert.equal(r2.status, 400);
    assert.equal(r2.body.error, 'invalid_body');

    // Missing payload
    const r3 = await postFull(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1', type: 'note' },
    });
    assert.equal(r3.status, 400);
    assert.equal(r3.body.error, 'invalid_body');
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('GET /v1/signals without userId returns 400', async () => {
  const proc = startServer();
  await wait(500);

  try {
    const { status, body } = await getFull(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
    });
    assert.equal(status, 400);
    assert.equal(body.error, 'missing_userId');
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('GET /v1/signals returns stored signals', async () => {
  const proc = startServer();
  await wait(500);

  try {
    const userId = `u-get-${Date.now()}`;

    // Create two signals
    await postFull(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId, type: 'note', payload: 'first' },
    });
    await postFull(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId, type: 'event', payload: 'second' },
    });

    // Fetch them
    const { status, body } = await getFull(`${BASE}/v1/signals?userId=${userId}&limit=10`, {
      headers: { 'x-api-key': 'k' },
    });
    assert.equal(status, 200);
    assert.ok(Array.isArray(body.items), 'items should be an array');
    assert.equal(body.items.length, 2, 'Should have 2 signals');
    // Most recent first
    assert.equal(body.items[0].payload, 'second');
    assert.equal(body.items[1].payload, 'first');
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('GET /v1/signals respects limit parameter', async () => {
  const proc = startServer();
  await wait(500);

  try {
    const userId = `u-limit-${Date.now()}`;

    // Create 3 signals
    for (let i = 0; i < 3; i++) {
      await postFull(`${BASE}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId, type: 'note', payload: `item-${i}` },
      });
    }

    // Fetch with limit=2
    const { status, body } = await getFull(`${BASE}/v1/signals?userId=${userId}&limit=2`, {
      headers: { 'x-api-key': 'k' },
    });
    assert.equal(status, 200);
    assert.equal(body.items.length, 2, 'Should respect limit=2');
  } finally {
    proc.kill();
    await wait(200);
  }
});

// ── Helpers ──

async function postFull(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        let chunks = '';
        res.on('data', (d) => (chunks += d));
        res.on('end', () =>
          resolve({ status: res.statusCode, body: JSON.parse(chunks || '{}') })
        );
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function getFull(url, { headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', headers }, (res) => {
      let chunks = '';
      res.on('data', (d) => (chunks += d));
      res.on('end', () =>
        resolve({ status: res.statusCode, body: JSON.parse(chunks || '{}') })
      );
    });
    req.on('error', reject);
    req.end();
  });
}
