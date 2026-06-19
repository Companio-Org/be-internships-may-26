import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

test('rate limit: allow 5 per minute, 6th is 429', async () => {
  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9092', RATE_LIMIT_PER_MIN: '5' },
    cwd: process.cwd(),
    stdio: 'pipe'
  });

  proc.stderr.on('data', d => console.error('SERVER ERR:', d.toString()));
  proc.stdout.on('data', d => console.log('SERVER OUT:', d.toString()));

  await wait(800);

  const base = 'http://127.0.0.1:9092';
  const statuses = [];
  for (let i = 0; i < 6; i++) {
    const code = await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1', type: 'note', payload: String(i) }
    });
    statuses.push(code);
  }

  const counts = statuses.reduce((acc, c) => (acc[c] = (acc[c] || 0) + 1, acc), {});
  assert.ok(counts[201] >= 5, `Expected 5 success, got: ${JSON.stringify(counts)}`);
  assert.ok(counts[429] >= 1, `Expected 1 rate limit, got: ${JSON.stringify(counts)}`);
  proc.kill();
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