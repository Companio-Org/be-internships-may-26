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

test('rate limit: allow 5 per minute, 6th is 429', async () => {
  const proc = spawn('node', ['src/server.js'], { env: { ...process.env, API_KEY: 'k', PORT: '9092', RATE_LIMIT_PER_MIN: '5' } });
  try {
    await waitForServer('9092');

    const base = 'http://localhost:9092';
    const userId = 'u_rl_' + Math.random();
    const statuses = [];
    for (let i=0;i<6;i++){
      const code = await postStatus(`${base}/v1/signals`, {
        headers: { 'x-api-key': 'k' },
        body: { userId, type: 'note', payload: String(i) }
      });
      statuses.push(code);
    }
    const counts = statuses.reduce((acc,c)=> (acc[c]=(acc[c]||0)+1, acc), {});
    assert.ok(counts[200] >= 5);
    assert.ok(counts[429] >= 1);
  } finally {
    proc.kill();
  }
});

async function postStatus(url, { headers, body }){
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.write(data); req.end();
  });
}
