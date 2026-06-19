import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

export async function startServer(t, env = {}) {
  const port = await getFreePort();
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'signals-test-'));
  const databaseUrl = path.join(testDir, 'signals.db');
  const proc = spawn('node', ['src/server.js'], {
    env: {
      ...process.env,
      API_KEY: 'k',
      PORT: String(port),
      DATABASE_URL: databaseUrl,
      DB_FAIL_RATE: '0',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  proc.stdout.on('data', (chunk) => { output += chunk.toString(); });
  proc.stderr.on('data', (chunk) => { output += chunk.toString(); });

  t.after(async () => {
    if (!proc.killed) proc.kill();
    await Promise.race([
      new Promise((resolve) => proc.once('exit', resolve)),
      wait(500),
    ]);
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  await waitForHealth(port, proc, () => output);
  return { base: `http://localhost:${port}`, databaseUrl };
}

export async function postJson(url, { headers = {}, body = {} } = {}) {
  return requestJson(url, {
    method: 'POST',
    headers: withDefaultApiKey({ 'content-type': 'application/json' }, headers),
    body,
  });
}

export async function getJson(url, { headers = {} } = {}) {
  return requestJson(url, {
    method: 'GET',
    headers: withDefaultApiKey({}, headers),
  });
}

function withDefaultApiKey(baseHeaders, headers) {
  const merged = { ...baseHeaders };
  const hasApiKey = Object.hasOwn(headers, 'x-api-key') || Object.hasOwn(headers, 'X-API-Key');
  if (!hasApiKey) merged['x-api-key'] = 'k';

  for (const [key, value] of Object.entries(headers)) {
    if (value === null || typeof value === 'undefined') {
      delete merged[key];
    } else {
      merged[key] = value;
    }
  }

  return merged;
}

async function requestJson(url, { method, headers, body }) {
  return new Promise((resolve, reject) => {
    const data = typeof body === 'undefined' ? null : JSON.stringify(body);
    const req = http.request(url, { method, headers }, (res) => {
      let chunks = '';
      res.on('data', (chunk) => { chunks += chunk; });
      res.on('end', () => {
        const parsed = chunks ? JSON.parse(chunks) : {};
        resolve({ status: res.statusCode, body: parsed, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

async function waitForHealth(port, proc, getOutput) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`server exited before becoming healthy: ${getOutput()}`);
    }
    try {
      const res = await requestJson(`http://localhost:${port}/healthz`, { method: 'GET' });
      if (res.status === 200) return;
    } catch {
      await wait(50);
    }
  }
  throw new Error(`server did not become healthy: ${getOutput()}`);
}
