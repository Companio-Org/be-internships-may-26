import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

test('idempotency returns same resource for same key', async () => {
  const proc = spawn(
    'node',
    ['src/server.js'],
    {
      env: {
        ...process.env,
        API_KEY: 'k',
        PORT: '9091'
      }
    }
  );

  await wait(500);

  const base = 'http://localhost:9091';
  const idem = 'same-key';

  const a = await postJson(`${base}/v1/signals`, {
    headers: {
      'x-api-key': 'k',
      'Idempotency-Key': idem
    },
    body: {
      userId: 'u1',
      type: 'note',
      payload: 'x'
    }
  });

  const b = await postJson(`${base}/v1/signals`, {
    headers: {
      'x-api-key': 'k',
      'Idempotency-Key': idem
    },
    body: {
      userId: 'u1',
      type: 'note',
      payload: 'x'
    }
  });

  assert.ok(a.id);
  assert.ok(b.id);

  assert.equal(a.id, b.id);
  assert.equal(
    a.idempotencyKey,
    b.idempotencyKey
  );

  proc.kill();
});

test('concurrent idempotency requests return same resource', async () => {
  const proc = spawn(
    'node',
    ['src/server.js'],
    {
      env: {
        ...process.env,
        API_KEY: 'k',
        PORT: '9092'
      }
    }
  );

  await wait(500);

  const base = 'http://localhost:9092';
  const idem = 'parallel-key';

  const requests = [];

  for (let i = 0; i < 10; i++) {
    requests.push(
      postJson(`${base}/v1/signals`, {
        headers: {
          'x-api-key': 'k',
          'Idempotency-Key': idem
        },
        body: {
          userId: 'u1',
          type: 'note',
          payload: 'parallel'
        }
      })
    );
  }

  const results =
    await Promise.all(requests);

  for (const result of results) {
    assert.ok(result.id);

    assert.equal(
      result.idempotencyKey,
      idem
    );
  }

  const ids = new Set(
    results.map(r => r.id)
  );

  assert.equal(ids.size, 1);

  proc.kill();
});

test('idempotent requests survive transient db failures', async () => {
  const proc = spawn(
    'node',
    ['src/server.js'],
    {
      env: {
        ...process.env,
        API_KEY: 'k',
        PORT: '9093',
        DB_FAIL_RATE: '0.3'
      }
    }
  );

  await wait(500);

  const result = await postJson(
    'http://localhost:9093/v1/signals',
    {
      headers: {
        'x-api-key': 'k',
        'Idempotency-Key': 'retry-key'
      },
      body: {
        userId: 'u1',
        type: 'note',
        payload: 'retry'
      }
    }
  );

  assert.ok(result.id);

  proc.kill();
});

async function postJson(
  url,
  { headers, body }
) {
  return new Promise(
    (resolve, reject) => {

      const data =
        JSON.stringify(body);

      const req =
        http.request(
          url,
          {
            method: 'POST',
            headers: {
              'content-type':
                'application/json',
              ...headers
            }
          },
          (res) => {

            let chunks = '';

            res.on(
              'data',
              d => {
                chunks += d;
              }
            );

            res.on(
              'end',
              () => {
                resolve(
                  JSON.parse(
                    chunks || '{}'
                  )
                );
              }
            );
          }
        );

      req.on(
        'error',
        reject
      );

      req.write(data);
      req.end();
    }
  );
}