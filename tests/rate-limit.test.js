import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

const PORT = 9092;
const BASE = `http://localhost:${PORT}`;
const ENV = { ...process.env, API_KEY: 'k', PORT: String(PORT), RATE_LIMIT_PER_MIN: '5', DATABASE_URL: './data/test-rate.db', DB_FAIL_RATE: '0' };

function startServer() {
  return spawn('node', ['src/server.js'], { env: ENV, stdio: 'pipe' });
}

test('rate limit: allow 5 per minute, 6th is 429', async () => {
  const proc = startServer();
  await wait(500);

  try {
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const code = await postStatus(`${BASE}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: 'u-rate-1', type: 'note', payload: String(i) },
      });
      statuses.push(code);
    }
    const counts = statuses.reduce((acc, c) => ((acc[c] = (acc[c] || 0) + 1), acc), {});
    assert.ok(counts[200] >= 5, `Expected at least 5 200s, got ${counts[200]}`);
    assert.ok(counts[429] >= 1, `Expected at least 1 429, got ${counts[429]}`);
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('rate limit: different users have independent limits', async () => {
  const proc = startServer();
  await wait(500);

  try {
    // User A sends 5 requests (should all pass)
    for (let i = 0; i < 5; i++) {
      await postStatus(`${BASE}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: 'user-a', type: 'note', payload: String(i) },
      });
    }

    // User B should still be able to send (independent limit)
    const statusB = await postStatus(`${BASE}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'user-b', type: 'note', payload: 'first' },
    });
    assert.equal(statusB, 200, 'User B should not be affected by User A rate limit');
  } finally {
    proc.kill();
    await wait(200);
  }
});

test('rate limit: burst of parallel requests is correctly limited', async () => {
  const proc = startServer();
  await wait(500);

  try {
    // Fire 8 parallel requests from the same user
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        postStatus(`${BASE}/v1/signals`, {
          headers: { 'x-api-key': 'k' },
          body: { userId: 'burst-user', type: 'note', payload: String(i) },
        })
      )
    );

    const ok = results.filter((s) => s === 200).length;
    const limited = results.filter((s) => s === 429).length;
    assert.ok(ok <= 5, `Expected at most 5 200s, got ${ok}`);
    assert.ok(limited >= 3, `Expected at least 3 429s, got ${limited}`);
  } finally {
    proc.kill();
    await wait(200);
  }
});

// ── Helpers ──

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
