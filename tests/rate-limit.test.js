import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { checkRateLimit, RateLimitError } from '../src/rateLimit.js';
import app from '../src/server.js';

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('rate limit', () => {
  it('allows up to the limit sequentially', () => {
    const userId = 'user-seq-' + Date.now();
    for (let i = 0; i < 5; i++) {
      expect(() => checkRateLimit(userId)).not.toThrow();
    }
  });

  it('blocks on the 6th request', () => {
    const userId = 'user-block-' + Date.now();
    for (let i = 0; i < 5; i++) checkRateLimit(userId);
    expect(() => checkRateLimit(userId)).toThrow(RateLimitError);
  });

  it('retryAfter is a positive integer', () => {
    const userId = 'user-retry-' + Date.now();
    for (let i = 0; i < 5; i++) checkRateLimit(userId);
    try {
      checkRateLimit(userId);
    } catch (err) {
      expect(err).toBeInstanceOf(RateLimitError);
      expect(err.retryAfter).toBeGreaterThan(0);
      expect(Number.isInteger(err.retryAfter)).toBe(true);
    }
  });

  it('resets after window expires', () => {
    const userId = 'user-reset-' + Date.now();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    for (let i = 0; i < 5; i++) checkRateLimit(userId);
    expect(() => checkRateLimit(userId)).toThrow(RateLimitError);
    Date.now.mockReturnValue(now + 61000);
    expect(() => checkRateLimit(userId)).not.toThrow();
    vi.restoreAllMocks();
  });

  it('concurrent burst — exactly LIMIT requests pass', async () => {
    const userId = 'burst-user-' + Date.now();
    const total = 10;
    const results = await Promise.allSettled(
      Array.from({ length: total }, () =>
        app.inject({
          method: 'POST',
          url: '/v1/signals',
          headers: { 'x-api-key': 'test-key-1' },
          payload: { userId, type: 'burst', payload: {} },
        })
      )
    );
    const passed = results.filter(r => r.value?.statusCode === 201).length;
    const blocked = results.filter(r => r.value?.statusCode === 429).length;
    expect(passed).toBe(5);
    expect(blocked).toBe(5);
  });
});
