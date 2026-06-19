import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

const BASE = 'http://localhost:9092';
const API_KEY = 'k';
const ENV = { ...process.env, API_KEY, PORT: '9092', RATE_LIMIT_PER_MIN: '5', DATABASE_URL: './data/test_rl.db', DB_FAIL_RATE: '0' };

function startServer() {
  return spawn('node', ['src/server.js'], { env: ENV, stdio: 'pipe' });
}

/* ------------------------------------------------------------------ */
test('rate limit: allow 5 per minute, 6th is 429', async () => {
  const proc = startServer();
  await wait(1500);

  const uid = 'rl-user-' + Date.now();
  const statuses = [];

  for (let i = 0; i < 6; i++) {
    const code = await postStatus(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': API_KEY },
      body: { userId: uid, type: 'note', payload: String(i) },
    });
    statuses.push(code);
  }

  const counts = statuses.reduce((acc, c) => ((acc[c] = (acc[c] || 0) + 1), acc), {});
  assert.equal(counts[200], 5, `expected 5 OK responses, got ${counts[200]}`);
  assert.equal(counts[429], 1, `expected 1 rate-limited response, got ${counts[429]}`);

  proc.kill();
});

/* ------------------------------------------------------------------ */
test('rate limit: different userIds are independent', async () => {
  const proc = startServer();
  await wait(1500);

  const ts = Date.now();
  const results = {};

  // Send 5 requests for user A (should all succeed)
  for (let i = 0; i < 5; i++) {
    await postStatus(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': API_KEY },
      body: { userId: 'rl-a-' + ts, type: 'note', payload: String(i) },
    });
  }

  // user B should still be able to send (independent bucket)
  const statusB = await postStatus(`${BASE}/v1/signals`, {
    headers: { 'x-api-key': API_KEY },
    body: { userId: 'rl-b-' + ts, type: 'note', payload: 'b0' },
  });
  assert.equal(statusB, 200, 'user B should not be rate-limited by user A');

  proc.kill();
});

/* ------------------------------------------------------------------ */
test('rate limit: burst of concurrent requests respected', async () => {
  const proc = startServer();
  await wait(1500);

  const uid = 'rl-burst-' + Date.now();

  // Fire 8 concurrent requests
  const promises = Array.from({ length: 8 }, (_, i) =>
    postStatus(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': API_KEY },
      body: { userId: uid, type: 'note', payload: String(i) },
    })
  );

  const statuses = await Promise.all(promises);
  const ok = statuses.filter((s) => s === 200).length;
  const limited = statuses.filter((s) => s === 429).length;

  assert.equal(ok, 5, `expected exactly 5 OK under burst, got ${ok}`);
  assert.equal(limited, 3, `expected exactly 3 rate-limited under burst, got ${limited}`);

  proc.kill();
});

/* ------------------------------------------------------------------ */
test('rate limit response includes remaining and resetMs', async () => {
  const proc = startServer();
  await wait(1500);

  const uid = 'rl-meta-' + Date.now();

  // Exhaust limit
  for (let i = 0; i < 5; i++) {
    await postStatus(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': API_KEY },
      body: { userId: uid, type: 'note', payload: String(i) },
    });
  }

  // 6th request should return rate limit info
  const res = await postJson(`${BASE}/v1/signals`, {
    headers: { 'x-api-key': API_KEY },
    body: { userId: uid, type: 'note', payload: 'extra' },
  });

  assert.equal(res.error, 'rate_limited');
  assert.equal(typeof res.remaining, 'number');
  assert.equal(typeof res.resetMs, 'number');

  proc.kill();
});

/* ------------------------------------------------------------------ */
/* helpers */

async function postStatus(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function postJson(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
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
