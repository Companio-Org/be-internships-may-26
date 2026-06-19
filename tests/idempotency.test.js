import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

// ---------------------------------------------------------------
// Helper: send a POST and return the parsed JSON body
// ---------------------------------------------------------------
async function postJson(url, { headers, body }) {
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
        res.on('end', () => resolve(JSON.parse(chunks || '{}')));
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

/**
 * Start a server on the given port with a unique DB file.
 * Returns { proc, base } and waits for startup.
 */
async function startServer(port, extraEnv = {}) {
  const dbPath = `./data/test_${port}_${Date.now()}.db`;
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
// 1. Basic idempotency -- same key returns same resource
// ---------------------------------------------------------------
test('idempotency returns same resource for same key', async () => {
  const { proc, base } = await startServer(9201);

  try {
    const idem = `same-key-${Date.now()}`;

    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });

    assert.equal(a.id, b.id, 'both responses should have the same id');
    assert.equal(a.idempotencyKey, b.idempotencyKey, 'idempotency keys must match');
  } finally {
    proc.kill();
    await wait(100);
  }
});

// ---------------------------------------------------------------
// 2. Concurrent idempotent requests -- no duplicates
// ---------------------------------------------------------------
test('concurrent requests with same idempotency key produce no duplicates', async () => {
  const { proc, base } = await startServer(9202);

  try {
    const idem = `concurrent-key-${Date.now()}`;

    // Fire 5 concurrent identical requests
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        postJson(`${base}/v1/signals`, {
          headers: { 'x-api-key': 'k', 'Idempotency-Key': idem },
          body: { userId: 'u2', type: 'click', payload: 'btn' },
        })
      )
    );

    // All must have the same id
    const ids = results.map((r) => r.id);
    const uniqueIds = [...new Set(ids)];
    assert.equal(uniqueIds.length, 1, `expected 1 unique id, got ${uniqueIds.length}: ${ids}`);
  } finally {
    proc.kill();
    await wait(100);
  }
});

// ---------------------------------------------------------------
// 3. Different idempotency keys produce different resources
// ---------------------------------------------------------------
test('different idempotency keys create different resources', async () => {
  const { proc, base } = await startServer(9203);

  try {
    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': `key-a-${Date.now()}` },
      body: { userId: 'u1', type: 'note', payload: 'a' },
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k', 'Idempotency-Key': `key-b-${Date.now()}` },
      body: { userId: 'u1', type: 'note', payload: 'b' },
    });

    assert.notEqual(a.id, b.id, 'different keys should produce different ids');
  } finally {
    proc.kill();
    await wait(100);
  }
});

// ---------------------------------------------------------------
// 4. No idempotency key always creates new entries
// ---------------------------------------------------------------
test('requests without idempotency key always create new signals', async () => {
  const { proc, base } = await startServer(9204);

  try {
    const a = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1', type: 'note', payload: 'x' },
    });

    assert.notEqual(a.id, b.id, 'without idempotency key, each request creates a new signal');
  } finally {
    proc.kill();
    await wait(100);
  }
});
