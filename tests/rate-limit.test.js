import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

test('rate limit: allow 5 per minute, 6th is 429', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9092', RATE_LIMIT_PER_MIN: '5' },
  });
  await wait(400);

  const base = 'http://localhost:9092';
  const statuses = [];
  for (let i = 0; i < 6; i++) {
    const code = await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1', type: 'note', payload: String(i) },
    });
    statuses.push(code);
  }
  const counts = statuses.reduce((acc, c) => ((acc[c] = (acc[c] || 0) + 1), acc), {});
  assert.ok(counts[200] >= 5, `Expected >= 5 x 200, got ${JSON.stringify(counts)}`);
  assert.ok(counts[429] >= 1, `Expected >= 1 x 429, got ${JSON.stringify(counts)}`);
  proc.kill();
});

test('rate limit: 10 concurrent requests — at most RATE allowed', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9095', RATE_LIMIT_PER_MIN: '5' },
  });
  await wait(400);

  const base = 'http://localhost:9095';

  // 10 simultaneous requests for the same userId
  const statuses = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: 'burst-user', type: 'note', payload: String(i) },
      })
    )
  );

  const counts = statuses.reduce((acc, c) => ((acc[c] = (acc[c] || 0) + 1), acc), {});
  // Exactly 5 should succeed, remaining should be 429
  assert.ok(counts[200] <= 5, `Expected <= 5 x 200 (rate=5), got ${JSON.stringify(counts)}`);
  assert.ok(counts[429] >= 5, `Expected >= 5 x 429, got ${JSON.stringify(counts)}`);
  proc.kill();
});

test('rate limit: different users are tracked independently', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9096', RATE_LIMIT_PER_MIN: '3' },
  });
  await wait(400);

  const base = 'http://localhost:9096';

  // 3 requests each for 2 different users — all should succeed
  const results = await Promise.all([
    ...Array.from({ length: 3 }, (_, i) =>
      postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: 'userA', type: 'note', payload: String(i) },
      })
    ),
    ...Array.from({ length: 3 }, (_, i) =>
      postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: 'userB', type: 'note', payload: String(i) },
      })
    ),
  ]);

  const counts = results.reduce((acc, c) => ((acc[c] = (acc[c] || 0) + 1), acc), {});
  assert.equal(counts[200], 6, `Expected 6 x 200 (3 per user), got ${JSON.stringify(counts)}`);
  proc.kill();
});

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
