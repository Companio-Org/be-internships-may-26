import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

test(
  'concurrent idempotency requests return same resource',
  async () => {
    const proc = spawn(
      'node',
      ['src/server.js'],
      {
        env: {
          ...process.env,
          API_KEY: 'k',
          PORT: '9093'
        }
      }
    );

    await wait(300);

    const requests = [];

    for (let i = 0; i < 20; i++) {
      requests.push(
        postJson(
          'http://localhost:9093/v1/signals',
          {
            headers: {
              'x-api-key': 'k',
              'Idempotency-Key':
                'concurrent-key'
            },
            body: {
              userId: 'u1',
              type: 'note',
              payload: 'x'
            }
          }
        )
      );
    }

    const results =
      await Promise.all(requests);

    const firstId = results[0].id;

    for (const result of results) {
      assert.equal(result.id, firstId);
    }

    proc.kill();
  }
);

async function postJson(
  url,
  { headers, body }
) {
  return new Promise(
    (resolve, reject) => {
      const data = JSON.stringify(body);

      const req = http.request(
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
            (d) => (chunks += d)
          );

          res.on('end', () =>
            resolve(
              JSON.parse(chunks || '{}')
            )
          );
        }
      );

      req.on('error', reject);
      req.write(data);
      req.end();
    }
  );
}