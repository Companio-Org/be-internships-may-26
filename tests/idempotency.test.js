import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import http from "node:http";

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

test("idempotency returns same resource for same key", async () => {
  const proc = spawn("node", ["src/server.js"], {
    env: { ...process.env, API_KEY: "k", PORT: "9091" },
  });
  try {
    const base = "http://localhost:9091";
    await waitForServer(base);
    const idem = "same-key";

    const a = await postJson(`${base}/v1/signals`, {
      headers: { "x-api-key": "k", "Idempotency-Key": idem },
      body: { userId: "u1", type: "note", payload: "x" },
    });
    const b = await postJson(`${base}/v1/signals`, {
      headers: { "x-api-key": "k", "Idempotency-Key": idem },
      body: { userId: "u1", type: "note", payload: "x" },
    });

    assert.equal(a.id, b.id);
    assert.equal(a.idempotencyKey, b.idempotencyKey);
  } finally {
    proc.kill();
  }
});

test("concurrency: simultaneous idempotent requests return same resource without duplicate insert", async () => {
  const proc = spawn("node", ["src/server.js"], {
    env: { ...process.env, API_KEY: "k", PORT: "9093" },
  });
  try {
    const base = "http://localhost:9093";
    await waitForServer(base);
    const idem = "concurrent-key-" + Date.now();

    const requests = Array.from({ length: 5 }).map(() =>
      postJson(`${base}/v1/signals`, {
        headers: { "x-api-key": "k", "Idempotency-Key": idem },
        body: { userId: "u1", type: "note", payload: "concurrent-payload" },
      }),
    );

    const responses = await Promise.all(requests);

    const firstId = responses[0].id;
    assert.ok(firstId, "ID should exist");
    for (const res of responses) {
      assert.equal(res.id, firstId);
      assert.equal(res.idempotencyKey, idem);
      assert.equal(res.payload, "concurrent-payload");
    }

    const listRes = await getJson(`${base}/v1/signals?userId=u1`, {
      headers: { "x-api-key": "k" },
    });
    const items = listRes.items || [];
    const matched = items.filter((item) => item.idempotencyKey === idem);
    assert.equal(
      matched.length,
      1,
      "Only one record should be in database for this key",
    );
  } finally {
    proc.kill();
  }
});

test("transient db failures: retry handles busy errors transparently and prevents duplicates", async () => {
  const proc = spawn("node", ["src/server.js"], {
    env: { ...process.env, API_KEY: "k", PORT: "9094", DB_FAIL_RATE: "0.5" },
  });
  try {
    const base = "http://localhost:9094";
    await waitForServer(base);
    const idem = "retry-key-" + Date.now();

    const a = await postJson(`${base}/v1/signals`, {
      headers: { "x-api-key": "k", "Idempotency-Key": idem },
      body: { userId: "u2", type: "status", payload: "retry-test" },
    });

    assert.ok(
      a.id,
      "Should succeed despite database failures due to transparent retries",
    );
    assert.equal(a.idempotencyKey, idem);

    const b = await postJson(`${base}/v1/signals`, {
      headers: { "x-api-key": "k", "Idempotency-Key": idem },
      body: { userId: "u2", type: "status", payload: "retry-test" },
    });

    assert.equal(
      b.id,
      a.id,
      "Should return the exact same resource ID on idempotent retry",
    );

    const listRes = await getJson(`${base}/v1/signals?userId=u2`, {
      headers: { "x-api-key": "k" },
    });
    const items = listRes.items || [];
    const matched = items.filter((item) => item.idempotencyKey === idem);
    assert.equal(matched.length, 1, "No duplicate insertions should occur");
  } finally {
    proc.kill();
  }
});

async function postJson(url, { headers, body }) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
      },
      (res) => {
        let chunks = "";
        res.on("data", (d) => (chunks += d));
        res.on("end", () => resolve(JSON.parse(chunks || "{}")));
      },
    );
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

async function getJson(url, { headers }) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: "GET", headers }, (res) => {
      let chunks = "";
      res.on("data", (d) => (chunks += d));
      res.on("end", () => resolve(JSON.parse(chunks || "{}")));
    });
    req.on("error", reject);
    req.end();
  });
}
