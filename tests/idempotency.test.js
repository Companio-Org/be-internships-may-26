import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';
import fs from 'node:fs';

test('idempotency returns same resource for same key', async () => {
  const dbPath = './data/test-idem.db';
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);

  const proc = spawn('node', ['src/server.js'], {
    env: { ...process.env, API_KEY: 'k', PORT: '9091', DATABASE_URL: dbPath },
  });
  const base = 'http://localhost:9091';
  await waitForServer(`${base}/healthz`);
  proc.on('exit', () => {});

  const idem = 'same-key';

  const a = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
    body: { userId: 'u1', type: 'note', payload: 'x' },
  });
  const b = await postJson(`${base}/v1/signals`, {
    headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
    body: { userId: 'u1', type: 'note', payload: 'x' },
  });

  assert.equal(a.id, b.id);
  assert.equal(a.idempotencyKey, b.idempotencyKey);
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

async function postJson(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let chunks = '';
      res.on('data', (d) => (chunks += d));
      res.on('end', () => resolve(JSON.parse(chunks || '{}')));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}
