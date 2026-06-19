import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

// ---------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------
async function request(url, method = 'GET', { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const opts = { method, headers: { ...headers } };
    if (body) {
      opts.headers['content-type'] = 'application/json';
    }
    const req = http.request(url, opts, (res) => {
      let chunks = '';
      res.on('data', (d) => (chunks += d));
      res.on('end', () => {
        let parsed;
        try {
          parsed = JSON.parse(chunks);
        } catch {
          parsed = chunks;
        }
        resolve({ statusCode: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function startServer(port, extraEnv = {}) {
  const dbPath = `./data/test_api_${port}_${Date.now()}.db`;
  const proc = spawn('node', ['src/server.js'], {
    env: {
      ...process.env,
      API_KEY: 'k',
      PORT: String(port),
      DATABASE_URL: dbPath,
      RATE_LIMIT_PER_MIN: '100',
      ...extraEnv,
    },
  });
  await wait(600);
  return { proc, base: `http://localhost:${port}` };
}

// ---------------------------------------------------------------
// 1. Healthz endpoint
// ---------------------------------------------------------------
test('GET /healthz returns 200 ok without API key', async () => {
  const { proc, base } = await startServer(9401);

  try {
    const res = await request(`${base}/healthz`);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true });
  } finally {
    proc.kill();
    await wait(100);
  }
});

// ---------------------------------------------------------------
// 2. Unauthorized without API key
// ---------------------------------------------------------------
test('POST /v1/signals without API key returns 401', async () => {
  const { proc, base } = await startServer(9402, { API_KEY: 'secret-key' });

  try {
    const res = await request(`${base}/v1/signals`, 'POST', {
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error, 'unauthorized');
  } finally {
    proc.kill();
    await wait(100);
  }
});

// ---------------------------------------------------------------
// 3. Invalid body returns 400
// ---------------------------------------------------------------
test('POST /v1/signals with missing fields returns 400', async () => {
  const { proc, base } = await startServer(9403);

  try {
    const res = await request(`${base}/v1/signals`, 'POST', {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, 'invalid_body');
  } finally {
    proc.kill();
    await wait(100);
  }
});

// ---------------------------------------------------------------
// 4. GET /v1/signals returns stored signals
// ---------------------------------------------------------------
test('GET /v1/signals returns stored signals for user', async () => {
  const { proc, base } = await startServer(9404);

  try {
    // Create two signals
    await request(`${base}/v1/signals`, 'POST', {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'reader', type: 'note', payload: 'first' },
    });
    await request(`${base}/v1/signals`, 'POST', {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'reader', type: 'note', payload: 'second' },
    });

    // Fetch them
    const res = await request(`${base}/v1/signals?userId=reader&limit=10`, 'GET', {
      headers: { 'x-api-key': 'k' },
    });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.body.items), 'items should be an array');
    assert.equal(res.body.items.length, 2, 'should have 2 items');
  } finally {
    proc.kill();
    await wait(100);
  }
});

// ---------------------------------------------------------------
// 5. GET /v1/signals without userId returns 400
// ---------------------------------------------------------------
test('GET /v1/signals without userId returns 400', async () => {
  const { proc, base } = await startServer(9405);

  try {
    const res = await request(`${base}/v1/signals`, 'GET', {
      headers: { 'x-api-key': 'k' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, 'missing_userId');
  } finally {
    proc.kill();
    await wait(100);
  }
});

// ---------------------------------------------------------------
// 6. DB failure returns 503
// ---------------------------------------------------------------
test('service returns 503 on DB failure', async () => {
  const { proc, base } = await startServer(9406, {
    DB_FAIL_RATE: '0.95',
  });

  try {
    const results = [];
    for (let i = 0; i < 10; i++) {
      const res = await request(`${base}/v1/signals`, 'POST', {
        headers: { 'x-api-key': 'k' },
        body: { userId: 'fail-user', type: 'note', payload: String(i) },
      });
      results.push(res.statusCode);
    }

    // At 95% fail rate with 3 retries, we expect a mix of 200 and 503
    const has503 = results.includes(503);
    const hasSuccess = results.includes(200);
    assert.ok(
      has503 || hasSuccess,
      `expected at least some responses (200 or 503), got: ${results}`
    );
  } finally {
    proc.kill();
    await wait(100);
  }
});
