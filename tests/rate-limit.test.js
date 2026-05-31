import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';

test('rate limit: allow 5 per minute, 6th is 429', async () => {
  const proc = spawn(
    'node',
    ['src/server.js'],
    {
      env: {
        ...process.env,
        API_KEY: 'k',
        PORT: '9092',
        RATE_LIMIT_PER_MIN: '5'
      }
    }
  );

  await wait(500);

  const base = 'http://localhost:9092';

  const statuses = [];

  for (let i = 0; i < 6; i++) {
    const code = await postStatus(
      `${base}/v1/signals`,
      {
        headers: {
          'x-api-key': 'k'
        },
        body: {
          userId: 'u1',
          type: 'note',
          payload: String(i)
        }
      }
    );

    statuses.push(code);
  }

  const success =
    statuses.filter(
      s => s === 200
    ).length;

  const limited =
    statuses.filter(
      s => s === 429
    ).length;

  assert.equal(success, 5);
  assert.equal(limited, 1);

  proc.kill();
});

test('parallel requests respect rate limit', async () => {
  const proc = spawn(
    'node',
    ['src/server.js'],
    {
      env: {
        ...process.env,
        API_KEY: 'k',
        PORT: '9093',
        RATE_LIMIT_PER_MIN: '5'
      }
    }
  );

  await wait(500);

  const base = 'http://localhost:9093';

  const requests = [];

  for (let i = 0; i < 20; i++) {
    requests.push(
      postStatus(
        `${base}/v1/signals`,
        {
          headers: {
            'x-api-key': 'k'
          },
          body: {
            userId: 'parallel-user',
            type: 'note',
            payload: String(i)
          }
        }
      )
    );
  }

  const statuses =
    await Promise.all(requests);

  const success =
    statuses.filter(
      s => s === 200
    ).length;

  const limited =
    statuses.filter(
      s => s === 429
    ).length;

  assert.ok(success <= 5);
  assert.ok(limited >= 15);
});

test('rate limit is isolated per user', async () => {
  const proc = spawn(
    'node',
    ['src/server.js'],
    {
      env: {
        ...process.env,
        API_KEY: 'k',
        PORT: '9094',
        RATE_LIMIT_PER_MIN: '5'
      }
    }
  );

  await wait(500);

  const base = 'http://localhost:9094';

  const user1 = [];
  const user2 = [];

  for (let i = 0; i < 5; i++) {

    user1.push(
      postStatus(
        `${base}/v1/signals`,
        {
          headers: {
            'x-api-key': 'k'
          },
          body: {
            userId: 'user1',
            type: 'note',
            payload: String(i)
          }
        }
      )
    );

    user2.push(
      postStatus(
        `${base}/v1/signals`,
        {
          headers: {
            'x-api-key': 'k'
          },
          body: {
            userId: 'user2',
            type: 'note',
            payload: String(i)
          }
        }
      )
    );
  }

  const results1 =
    await Promise.all(user1);

  const results2 =
    await Promise.all(user2);

  assert.equal(
    results1.filter(x => x === 200).length,
    5
  );

  assert.equal(
    results2.filter(x => x === 200).length,
    5
  );

  proc.kill();
});

async function postStatus(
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

            res.resume();

            res.on(
              'end',
              () =>
                resolve(
                  res.statusCode
                )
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