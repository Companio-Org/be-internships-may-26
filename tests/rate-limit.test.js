import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import http from 'node:http';
import fs from 'fs';

// Generate unique temp database per test to avoid state pollution
function getTempDb() {
  return `./data/test-rl-${Date.now()}-${Math.random().toString(36).slice(2)}.db`;
}

// Cleanup any old rate limit test databases
function cleanupOldDbs() {
  try {
    const files = fs.readdirSync('./data');
    files.forEach(f => {
      if (f.startsWith('test-rl-')) {
        fs.unlinkSync(`./data/${f}`);
      }
    });
  } catch (e) {}
}

cleanupOldDbs();

test('rate limit: allow 5 per minute, 6th is 429', async () => {
  const dbPath = getTempDb();
  const proc = spawn('node', ['src/server.js'], { 
    env: { ...process.env, API_KEY: 'k', PORT: '9092', RATE_LIMIT_PER_MIN: '5', DATABASE_URL: dbPath }
  });
  await wait(300);

  const base = 'http://localhost:9092';
  const statuses = [];
  for (let i=0;i<6;i++){
    const code = await postStatus(`${base}/v1/signals`, {
      headers: { 'x-api-key': 'k' },
      body: { userId: 'u1', type: 'note', payload: String(i) }
    });
    statuses.push(code);
  }
  const counts = statuses.reduce((acc,c)=> (acc[c]=(acc[c]||0)+1, acc), {});
  console.log('Test 1 - statuses:', statuses);
  console.log('Test 1 - counts:', counts);
  assert.ok(counts[200] >= 5);
  assert.ok(counts[429] >= 1);
  proc.kill();
  await wait(200); // Ensure port is fully released
  
  // Cleanup temp database
  try { fs.unlinkSync(dbPath); } catch (e) {}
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
