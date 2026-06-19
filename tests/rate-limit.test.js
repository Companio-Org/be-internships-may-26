import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAndConsume, _resetForTesting } from '../src/rateLimit.js';

test('allows exactly RATE_LIMIT_PER_MIN requests', async () => {
  _resetForTesting();
  const limit = 5;
  const now = 1000000;

  for (let i = 0; i < limit; i++) {
    const result = checkAndConsume('user-a', now + i);
    assert.equal(result.ok, true, `request ${i + 1} should be allowed`);
    assert.equal(result.remaining, limit - (i + 1));
  }

  const denied = checkAndConsume('user-a', now + limit);
  assert.equal(denied.ok, false);
  assert.equal(denied.remaining, 0);
});

test('window slides correctly', async () => {
  _resetForTesting();
  const now = 1000000;
  const windowMs = 60_000;

  for (let i = 0; i < 5; i++) checkAndConsume('user-b', now);
  assert.equal(checkAndConsume('user-b', now).ok, false);

  const result = checkAndConsume('user-b', now + windowMs + 1);
  assert.equal(result.ok, true, 'should allow after window expires');
});

test('independent per user', async () => {
  _resetForTesting();
  const now = 1000000;

  for (let i = 0; i < 5; i++) checkAndConsume('user-c', now);
  assert.equal(checkAndConsume('user-c', now).ok, false);

  const result = checkAndConsume('user-d', now);
  assert.equal(result.ok, true);
  assert.equal(result.remaining, 4);
});

test('resetMs is correct', async () => {
  _resetForTesting();
  const now = 1000000;
  const result = checkAndConsume('user-e', now);
  assert.equal(result.resetMs, now + 60_000);
});

test('allows new requests as old ones expire', async () => {
  _resetForTesting();
  const now = 1000000;

  for (let i = 0; i < 5; i++) checkAndConsume('user-f', now);
  assert.equal(checkAndConsume('user-f', now).ok, false);

  const result = checkAndConsume('user-f', now + 60_001);
  assert.equal(result.ok, true);
});

test('concurrent burst allows exactly RATE_LIMIT_PER_MIN', async () => {
  _resetForTesting();
  const now = Date.now();

  const results = [];
  for (let i = 0; i < 20; i++) {
    results.push(checkAndConsume('burst-user', now));
  }

  assert.equal(results.filter((r) => r.ok).length, 5);
  assert.equal(results.filter((r) => !r.ok).length, 15);
});
