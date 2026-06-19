import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

// ---------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------
async function postFull(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
      },
      (res) => {
        let chunks = '';
        res.on('data', (d) => (chunks += d));
        res.on('end', () =>
          resolve({ statusCode: res.statusCode, body: JSON.parse(chunks || '{}') })
        );
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function postStatus(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
      },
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

async function startServer(port, extraEnv = {}) {
  const dbPath = `./data/test_rl_${port}_${Date.now()}.db`;
  const proc = spawn('node', ['src/server.js'], {
    env: {
      ...process.env,
      API_KEY: 'k',
      PORT: String(port),
      DATABASE_URL: dbPath,
      ...extraEnv,
    },
  });
  await wait(600);
  return { proc, base: `http://localhost:${port}` };
}

// ---------------------------------------------------------------
// 1. Basic rate limit: allow 5, block 6th
// ---------------------------------------------------------------
test('rate limit: allow 5 per minute, 6th is 429', async () => {
  const { proc, base } = await startServer(9301, { RATE_LIMIT_PER_MIN: '5' });

  try {
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const code = await postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: 'u1', type: 'note', payload: String(i) },
      });
      statuses.push(code);
    }
    const counts = statuses.reduce((acc, c) => ((acc[c] = (acc[c] || 0) + 1), acc), {});
    assert.ok(counts[200] >= 5, `expected at least 5 x 200, got ${counts[200]}`);
    assert.ok(counts[429] >= 1, `expected at least 1 x 429, got ${counts[429]}`);
  } finally {
    proc.kill();
    await wait(100);
  }
});

// ---------------------------------------------------------------
// 2. Rate limit per user isolation
// ---------------------------------------------------------------
test('rate limit is per-user: different users have independent limits', async () => {
  const { proc, base } = await startServer(9302, { RATE_LIMIT_PER_MIN: '3' });

  try {
    // Exhaust limit for userA (3 allowed, 4th blocked)
    const statusesA = [];
    for (let i = 0; i < 4; i++) {
      const code = await postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: 'userA', type: 'note', payload: String(i) },
      });
      statusesA.push(code);
    }
    assert.equal(statusesA[3], 429, 'userA 4th request should be 429');

    // userB should still be allowed
    const codeB = await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'userB', type: 'note', payload: 'first' },
    });
    assert.equal(codeB, 200, 'userB should not be affected by userA limit');
  } finally {
    proc.kill();
    await wait(100);
  }
});

// ---------------------------------------------------------------
// 3. Concurrent burst -- no race-condition leaks
// ---------------------------------------------------------------
test('rate limit under concurrent burst does not leak extra requests', async () => {
  const { proc, base } = await startServer(9303, { RATE_LIMIT_PER_MIN: '5' });

  try {
    // Fire 10 requests concurrently
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        postFull(`${base}/v1/signals`, {
          headers: { 'x-api-key': 'k' },
          body: { userId: 'burst-user', type: 'note', payload: String(i) },
        })
      )
    );

    const successes = results.filter((r) => r.statusCode === 200).length;
    const blocked = results.filter((r) => r.statusCode === 429).length;

    assert.ok(successes <= 5, `expected at most 5 successes, got ${successes}`);
    assert.ok(blocked >= 5, `expected at least 5 blocked, got ${blocked}`);
    assert.equal(successes + blocked, 10, 'all requests should be either 200 or 429');
  } finally {
    proc.kill();
    await wait(100);
  }
});

// ---------------------------------------------------------------
// 4. Rate limit response includes metadata
// ---------------------------------------------------------------
test('rate limit 429 response includes error and resetMs', async () => {
  const { proc, base } = await startServer(9304, { RATE_LIMIT_PER_MIN: '1' });

  try {
    // First should succeed
    await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'meta-user', type: 'note', payload: '1' },
    });

    // Second should be rate limited with proper body
    const result = await postFull(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'meta-user', type: 'note', payload: '2' },
    });

    assert.equal(result.statusCode, 429);
    assert.equal(result.body.error, 'rate_limited');
    assert.equal(typeof result.body.resetMs, 'number');
  } finally {
    proc.kill();
    await wait(100);
  }
});
