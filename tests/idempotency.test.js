import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

async function waitForServer(port) {
  const url = `http://localhost:${port}/healthz`;
  for (let i = 0; i < 50; i++) {
    try {
      await new Promise((resolve, reject) => {
        const req = http.get(url, (res) => {
          res.resume();
          if (res.statusCode === 200) resolve();
          else reject(new Error('not ready'));
        });
        req.on('error', reject);
      });
      return;
    } catch (e) {
      await wait(100);
    }
  }
  throw new Error(`Server on port ${port} did not start in time`);
}

test('idempotency returns same resource for same key', async () => {
  const proc = spawn('node', ['src/server.js'], { env: { ...process.env, API_KEY: 'k', PORT: '9091' } });
  try {
    await waitForServer('9091');

    const base = 'http://localhost:9091';
    const idem = 'same-key';
    const userId = 'u_idem_single_' + Math.random();

    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId, type: 'note', payload: 'x' }
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId, type: 'note', payload: 'x' }
    });

    assert.equal(a.id, b.id);
    assert.equal(a.idempotencyKey, b.idempotencyKey);
  } finally {
    proc.kill();
  }
});

test('idempotency: concurrent requests with same key return same resource and create only one record', async () => {
  const proc = spawn('node', ['src/server.js'], { stdio: 'inherit', env: { ...process.env, API_KEY: 'k', PORT: '9093', RATE_LIMIT_PER_MIN: '100' } });
  try {
    await waitForServer('9093');

    const base = 'http://localhost:9093';
    const idem = 'concurrent-key-' + Math.random();
    const userId = 'u_concurrent_' + Math.random();

    const requests = Array.from({ length: 15 }, (_, i) => 
      postJson(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
        body: { userId, type: 'test', payload: 'data' }
      })
    );

    const responses = await Promise.all(requests);
    const firstId = responses[0].id;
    
    assert.ok(firstId, 'Should have created a record and returned an ID');
    for (const res of responses) {
      assert.equal(res.id, firstId, 'All concurrent responses must return the same signal ID');
      assert.equal(res.idempotencyKey, idem, 'All concurrent responses must return the same idempotency key');
    }

    // Verify only one signal is in DB for this user
    const listRes = await getJson(`${base}/v1/signals?userId=${userId}`, {
      headers: { 'x-api-key': 'k' }
    });
    assert.equal(listRes.items.length, 1, 'Only one record should have been created in the database');
  } finally {
    proc.kill();
  }
});

test('idempotency: handles high database failure rate gracefully via retry/backoff', async () => {
  // Start server with 40% DB failure rate simulation
  const proc = spawn('node', ['src/server.js'], { stdio: 'inherit', env: { ...process.env, API_KEY: 'k', PORT: '9094', DB_FAIL_RATE: '0.4', RATE_LIMIT_MIN: '100', RATE_LIMIT_PER_MIN: '100' } });
  try {
    await waitForServer('9094');

    const base = 'http://localhost:9094';
    const idem = 'fail-retry-key-' + Math.random();

    // Send parallel requests; even with 40% DB failures, retry/backoff should ensure success
    const requests = Array.from({ length: 5 }, (_, i) => 
      postJson(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
        body: { userId: 'u_retry', type: 'test', payload: 'retry-val' }
      })
    );

    const responses = await Promise.all(requests);
    const firstId = responses[0].id;
    assert.ok(firstId, 'Should successfully obtain an ID despite simulated DB failures');
    for (const res of responses) {
      assert.equal(res.id, firstId);
    }
  } finally {
    proc.kill();
  }
});

async function postJson(url, { headers, body }){
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let chunks=''; res.on('data', d => chunks+=d);
      res.on('end', () => resolve(JSON.parse(chunks||'{}')));
    });
    req.on('error', reject);
    req.write(data); req.end();
  });
}

async function getJson(url, { headers }){
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', headers }, (res) => {
      let chunks=''; res.on('data', d => chunks+=d);
      res.on('end', () => resolve(JSON.parse(chunks||'{}')));
    });
    req.on('error', reject);
    req.end();
  });
}
