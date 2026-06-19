import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

test('rate limit: allow 5 per minute, 6th is 429', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9092', RATE_LIMIT_PER_MIN: '5', DATABASE_URL: './data/test-rate.db' },
    stdio: 'ignore'
  });
  await wait(500);

  try {
    const base = 'http://localhost:9092';
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const code = await postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId: 'u1', type: 'note', payload: String(i) }
      });
      statuses.push(code);
    }

    // First 5 should succeed (200), 6th should be rate limited (429)
    const successCount = statuses.filter(c => c === 200).length;
    const rateLimitCount = statuses.filter(c => c === 429).length;
    assert.ok(successCount >= 5, `Expected at least 5 successes, got ${successCount}`);
    assert.ok(rateLimitCount >= 1, `Expected at least 1 rate limit (429), got ${rateLimitCount}`);
  } finally {
    proc.kill();
    await wait(100);
  }
});

test('rate limit: different users have independent limits', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9093', RATE_LIMIT_PER_MIN: '2', DATABASE_URL: './data/test-rate2.db' },
    stdio: 'ignore'
  });
  await wait(500);

  try {
    const base = 'http://localhost:9093';

    // User A: 2 requests (should both succeed at limit=2)
    const a1 = await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'userA', type: 'note', payload: '1' }
    });
    const a2 = await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'userA', type: 'note', payload: '2' }
    });

    // User B: should still be allowed (independent limit)
    const b1 = await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'userB', type: 'note', payload: '1' }
    });

    // User A: 3rd request should be blocked
    const a3 = await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'userA', type: 'note', payload: '3' }
    });

    assert.equal(a1, 200, 'User A request 1 should succeed');
    assert.equal(a2, 200, 'User A request 2 should succeed');
    assert.equal(b1, 200, 'User B request 1 should succeed (independent limit)');
    assert.equal(a3, 429, 'User A request 3 should be rate limited');
  } finally {
    proc.kill();
    await wait(100);
  }
});

async function postStatus(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers }
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}
