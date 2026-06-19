import test from 'node:test';
import assert from 'node:assert/strict';
import { withRetry } from '../src/db.js';

test('withRetry: immediate success', async () => {
  let calls = 0;
  const result = await withRetry(() => { calls++; return 'ok'; });
  assert.equal(result, 'ok');
  assert.equal(calls, 1);
});

test('withRetry: retries on SQLITE_BUSY', async () => {
  let calls = 0;
  const result = await withRetry(() => {
    calls++;
    if (calls < 3) { const e = new Error('busy'); e.code = 'SQLITE_BUSY'; throw e; }
    return 'recovered';
  }, { baseDelayMs: 1, maxDelayMs: 5 });

  assert.equal(result, 'recovered');
  assert.equal(calls, 3);
});

test('withRetry: retries on SQLITE_LOCKED', async () => {
  let calls = 0;
  const result = await withRetry(() => {
    calls++;
    if (calls < 2) { const e = new Error('locked'); e.code = 'SQLITE_LOCKED'; throw e; }
    return 'unlocked';
  }, { baseDelayMs: 1, maxDelayMs: 5 });

  assert.equal(result, 'unlocked');
  assert.equal(calls, 2);
});

test('withRetry: does NOT retry SQLITE_CONSTRAINT', async () => {
  let calls = 0;
  await assert.rejects(async () => {
    await withRetry(() => {
      calls++;
      const e = new Error('constraint'); e.code = 'SQLITE_CONSTRAINT'; throw e;
    }, { baseDelayMs: 1, maxDelayMs: 5 });
  }, (err) => { assert.equal(err.code, 'SQLITE_CONSTRAINT'); return true; });
  assert.equal(calls, 1);
});

test('withRetry: does NOT retry generic errors', async () => {
  let calls = 0;
  await assert.rejects(async () => {
    await withRetry(() => { calls++; throw new Error('random'); }, { baseDelayMs: 1, maxDelayMs: 5 });
  }, (err) => { assert.equal(err.message, 'random'); return true; });
  assert.equal(calls, 1);
});

test('withRetry: gives up after maxRetries', async () => {
  let calls = 0;
  await assert.rejects(async () => {
    await withRetry(() => {
      calls++;
      const e = new Error('busy'); e.code = 'SQLITE_BUSY'; throw e;
    }, { maxRetries: 3, baseDelayMs: 1, maxDelayMs: 5 });
  }, (err) => { assert.equal(err.code, 'SQLITE_BUSY'); return true; });
  assert.equal(calls, 4); // 1 initial + 3 retries
});

test('withRetry: backoff produces non-zero total delay', async () => {
  const timestamps = [];
  let calls = 0;

  await assert.rejects(async () => {
    await withRetry(() => {
      calls++;
      timestamps.push(Date.now());
      const e = new Error('busy'); e.code = 'SQLITE_BUSY'; throw e;
    }, { maxRetries: 3, baseDelayMs: 20, maxDelayMs: 2000 });
  });

  assert.equal(timestamps.length, 4);
  assert.ok(timestamps[3] - timestamps[0] > 0);
});
