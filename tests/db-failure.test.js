import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

const PORT = 9093;
const BASE = `http://localhost:${PORT}`;

function startServer(extraEnv = {}) {
  return spawn('node', ['src/server.js'], {
    env: {
      ...process.env,
      API_KEY: 'k',
      PORT: String(PORT),
      DATABASE_URL: './data/test-dbfail.db',
      DB_FAIL_RATE: '0',
      ...extraEnv,
    },
    stdio: 'pipe',
  });
}

test('DB failure: returns 503 when DB always fails', async () => {
  // Use a high fail rate so the DB always fails (even with retries)
  const proc = startServer({ DB_FAIL_RATE: '1.0' });
  await wait(500);

  try {
    const { status, body } = await postFull(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u-fail', type: 'note', payload: 'should-fail' },
    });
    assert.equal(status, 503, 'Should return 503 when DB is unavailable');
    assert.equal(body.error, 'db_unavailable');
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('DB failure: GET returns 503 when DB always fails', async () => {
  const proc = startServer({ DB_FAIL_RATE: '1.0' });
  await wait(500);

  try {
    const { status, body } = await getFull(`${BASE}/v1/signals?userId=u1&limit=10`, {
      headers: { 'x-api-key': 'k' },
    });
    assert.equal(status, 503, 'GET should return 503 when DB is unavailable');
    assert.equal(body.error, 'db_unavailable');
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('DB failure: succeeds with low fail rate (retry works)', async () => {
  // Low fail rate — retries should eventually succeed
  const proc = startServer({ DB_FAIL_RATE: '0.3' });
  await wait(500);

  try {
    // Try several requests; at least some should succeed via retry
    const results = [];
    for (let i = 0; i < 5; i++) {
      const { status } = await postFull(`${BASE}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: `u-retry-${i}`, type: 'note', payload: `retry-${i}` },
      });
      results.push(status);
    }
    const successes = results.filter((s) => s === 200).length;
    assert.ok(successes >= 1, `Expected at least 1 success with retries, got ${successes} out of 5`);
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

async function getFull(url, { headers }) {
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
