import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import http from "node:http";
import { checkAndConsume } from "../src/rateLimit.js";

async function waitForServer(url, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await new Promise((resolve, reject) => {
        const req = http.get(`${url}/healthz`, (res) => {
          if (res.statusCode === 200) resolve();
          else reject(new Error("not_ready"));
          res.resume();
        });
        req.on("error", reject);
        req.end();
      });
      return;
    } catch {
      await wait(100);
    }
  }
  throw new Error(`Server failed to start on ${url} within ${timeoutMs}ms`);
}

test("rate limit: allow 5 per minute, 6th is 429", async () => {
  const proc = spawn("node", ["src/server.js"], {
    env: {
      ...process.env,
      API_KEY: "k",
      PORT: "9092",
      RATE_LIMIT_PER_MIN: "5",
    },
  });
  try {
    const base = "http://localhost:9092";
    await waitForServer(base);

    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const code = await postStatus(`${base}/v1/signals`, {
        headers: { "x-api-key": "k" },
        body: { userId: "u1", type: "note", payload: String(i) },
      });
      statuses.push(code);
    }
    const counts = statuses.reduce(
      (acc, c) => ((acc[c] = (acc[c] || 0) + 1), acc),
      {},
    );
    assert.ok(counts[200] >= 5, "Should allow at least 5 successful requests");
    assert.ok(counts[429] >= 1, "Should block the 6th request with 429");
  } finally {
    proc.kill();
  }
});

test("rate limit unit: sliding window boundary behavior", () => {
  const userId = "user_sliding_unit";

  // Supposing RATE_LIMIT_PER_MIN is 5 (default)
  // At t=1000, make 5 requests. They should all succeed.
  const baseTime = 1000;
  for (let i = 0; i < 5; i++) {
    const res = checkAndConsume(userId, baseTime);
    assert.equal(res.ok, true, `Request ${i + 1} at base time should succeed`);
    assert.equal(res.remaining, 5 - (i + 1));
  }

  // At t=2000, make a 6th request. It should fail.
  const res6 = checkAndConsume(userId, baseTime + 1000);
  assert.equal(res6.ok, false, "6th request within 60s window should fail");
  assert.equal(res6.remaining, 0);
  assert.equal(
    res6.resetMs,
    baseTime + 60000,
    "Reset time should be based on the oldest timestamp",
  );

  // At t=61500 (60.5s after baseTime), the first 5 requests should have expired.
  // A new request should succeed.
  const res7 = checkAndConsume(userId, baseTime + 60500);
  assert.equal(
    res7.ok,
    true,
    "Request after sliding window expires should succeed",
  );
  assert.equal(
    res7.remaining,
    4,
    "Remaining should be 4 since only the first 5 expired",
  );
});

async function postStatus(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}
