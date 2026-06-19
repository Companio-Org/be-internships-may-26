import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';
import fs from 'node:fs';

test('rate limit: allow 5 per minute, 6th is 429', async () => {
  const dbPath = './data/test-rate.db';
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);

  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9092', RATE_LIMIT_PER_MIN: '5', DATABASE_URL: dbPath },
  });
  const base = 'http://localhost:9092';
  await waitForServer(`${base}/healthz`);
  proc.on('exit', () => {});

  const statuses = [];
  for (let i = 0; i < 6; i++) {
    const code = await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1', type: 'note', payload: String(i) },
    });
    statuses.push(code);
  }
  const counts = statuses.reduce((acc, c) => ((acc[c] = (acc[c] || 0) + 1), acc), {});
  assert.ok(counts[200] >= 5);
  assert.ok(counts[429] >= 1);
  proc.kill();
});

async function waitForServer(url, tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const ok = await getStatus(url);
      if (ok) return;
    } catch {}
    await wait(100);
  }
  throw new Error('server did not start');
}

async function getStatus(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode === 200));
    }).on('error', reject);
  });
}

async function postStatus(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}
