import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

// ── helpers ───────────────────────────────────────────────────────────────────

async function postSignal(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        let chunks = '';
        res.on('data', (d) => (chunks += d));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(chunks || '{}') })
        );
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function spawnServer(port, extraEnv = {}) {
  return spawn('node', ['src/server.js'], {
    env: {
      ...process.env,
      API_KEY: 'testkey',
      PORT: String(port),
      DATABASE_URL: `./data/test-rl-${port}.db`,
      ...extraEnv,
    },
    cwd: process.cwd(),
  });
}

// ── tests ─────────────────────────────────────────────────────────────────────

test('1. rate limit: allow 5 per minute, 6th is 429', async () => {
  const proc = spawnServer(9092, { RATE_LIMIT_PER_MIN: '5' });
  await wait(400);
  const base = `http://localhost:9092`;

  const results = [];
  for (let i = 0; i < 6; i++) {
    const r = await postSignal(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'testkey' },
      body: { userId: 'rl-user1', type: 'note', payload: String(i) },
    });
    results.push(r.status);
  }

  const counts = results.reduce((acc, c) => ({ ...acc, [c]: (acc[c] || 0) + 1 }), {});
  assert.ok(counts[200] >= 5, `Expected >=5 successes, got ${JSON.stringify(counts)}`);
  assert.ok(counts[429] >= 1, `Expected >=1 rate-limited, got ${JSON.stringify(counts)}`);

  proc.kill();
});

test('2. 429 response includes Retry-After header', async () => {
  const proc = spawnServer(9097, { RATE_LIMIT_PER_MIN: '1' });
  await wait(400);
  const base = `http://localhost:9097`;

  // First request succeeds
  await postSignal(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'testkey' },
    body: { userId: 'rl-user-hdr', type: 'note', payload: '1' },
  });

  // Second is rate-limited — must have Retry-After header
  const r = await postSignal(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'testkey' },
    body: { userId: 'rl-user-hdr', type: 'note', payload: '2' },
  });
  assert.equal(r.status, 429);
  assert.ok(r.headers['retry-after'], 'Retry-After header must be present on 429');
  const retryAfter = Number(r.headers['retry-after']);
  assert.ok(retryAfter > 0 && retryAfter <= 60, `Retry-After must be 1-60 seconds, got ${retryAfter}`);

  proc.kill();
});

test('3. rate limits are independent per user', async () => {
  const proc = spawnServer(9098, { RATE_LIMIT_PER_MIN: '2' });
  await wait(400);
  const base = `http://localhost:9098`;

  // Exhaust user-A's limit
  for (let i = 0; i < 2; i++) {
    await postSignal(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'testkey' },
      body: { userId: 'user-A', type: 'note', payload: String(i) },
    });
  }
  const aBlocked = await postSignal(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'testkey' },
    body: { userId: 'user-A', type: 'note', payload: 'over' },
  });
  assert.equal(aBlocked.status, 429, 'user-A should be rate-limited');

  // user-B must still succeed
  const bOk = await postSignal(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'testkey' },
    body: { userId: 'user-B', type: 'note', payload: 'first' },
  });
  assert.equal(bOk.status, 200, 'user-B should not be affected by user-A limit');

  proc.kill();
});

test('4. burst of concurrent requests respects rate limit', async () => {
  const proc = spawnServer(9099, { RATE_LIMIT_PER_MIN: '5' });
  await wait(400);
  const base = `http://localhost:9099`;

  // Fire 10 concurrent requests from same user
  const requests = Array.from({ length: 10 }, (_, i) =>
    postSignal(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'testkey' },
      body: { userId: 'burst-user', type: 'note', payload: String(i) },
    })
  );
  const results = await Promise.all(requests);
  const statuses = results.map((r) => r.status);
  const counts = statuses.reduce((acc, c) => ({ ...acc, [c]: (acc[c] || 0) + 1 }), {});

  // Exactly 5 should succeed, rest should be 429
  assert.ok(counts[200] === 5, `Expected exactly 5 successes, got ${JSON.stringify(counts)}`);
  assert.ok(counts[429] === 5, `Expected exactly 5 rate-limited, got ${JSON.stringify(counts)}`);

  proc.kill();
});

test('5. rate limit state persists across server restarts (SQLite-backed)', async () => {
  const dbPath = `./data/test-rl-persist.db`;
  const env = { RATE_LIMIT_PER_MIN: '3', DATABASE_URL: dbPath };

  // Start first server instance, use 2 of 3 tokens
  const proc1 = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'testkey', PORT: '9100', ...env },
    cwd: process.cwd(),
  });
  await wait(400);
  for (let i = 0; i < 2; i++) {
    await postSignal('http://localhost:9100/v1/signals', {
      headers: { 'x-api-key': 'testkey' },
      body: { userId: 'persist-user', type: 'note', payload: String(i) },
    });
  }
  proc1.kill();
  await wait(200);

  // Restart on a different port (same DB)
  const proc2 = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'testkey', PORT: '9101', ...env },
    cwd: process.cwd(),
  });
  await wait(400);

  // 1 token remaining — 3rd request should succeed
  const r3 = await postSignal('http://localhost:9101/v1/signals', {
    headers: { 'x-api-key': 'testkey' },
    body: { userId: 'persist-user', type: 'note', payload: '3' },
  });
  assert.equal(r3.status, 200, 'Third request should still succeed (1 token remaining)');

  // 4th should be rate-limited (window carried over from pre-restart)
  const r4 = await postSignal('http://localhost:9101/v1/signals', {
    headers: { 'x-api-key': 'testkey' },
    body: { userId: 'persist-user', type: 'note', payload: '4' },
  });
  assert.equal(r4.status, 429, 'Fourth request should be rate-limited after restart');

  proc2.kill();
});
