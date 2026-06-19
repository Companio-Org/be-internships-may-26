import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../src/server.js';
import { db } from '../src/db.js';

const post = (body, headers = {}) =>
  app.inject({
    method: 'POST',
    url: '/v1/signals',
    headers: { 'x-api-key': 'test-key-1', ...headers },
    payload: body,
  });

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('idempotency', () => {
  it('returns 201 and creates a signal without idempotency key', async () => {
    const userId = 'no-key-' + Date.now();
    const res = await post({ userId, type: 'click', payload: { foo: 'bar' } });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.id).toBeDefined();
    expect(body.userId).toBe(userId);
  });

  it('same idempotency key returns identical response on second call', async () => {
    const userId = 'same-key-user-' + Date.now();
    const key = 'key-abc-' + Date.now();
    const payload1 = { userId, type: 'click', payload: { x: 1 } };
    const res1 = await post(payload1, { 'idempotency-key': key });
    expect(res1.statusCode).toBe(201);
    const body1 = JSON.parse(res1.body);

    const payload2 = { userId, type: 'click', payload: { x: 999 } };
    const res2 = await post(payload2, { 'idempotency-key': key });
    expect(res2.statusCode).toBe(201);
    const body2 = JSON.parse(res2.body);

    expect(body2.id).toBe(body1.id);
    expect(body2.payload).toEqual(body1.payload);
  });

  it('different idempotency keys create different signals', async () => {
    const userId = 'diff-key-user-' + Date.now();
    const res1 = await post({ userId, type: 'click', payload: {} }, { 'idempotency-key': 'dk-1' });
    const res2 = await post({ userId, type: 'click', payload: {} }, { 'idempotency-key': 'dk-2' });
    expect(res1.statusCode).toBe(201);
    expect(res2.statusCode).toBe(201);
    const b1 = JSON.parse(res1.body);
    const b2 = JSON.parse(res2.body);
    expect(b1.id).not.toBe(b2.id);
  });

  it('concurrent duplicate idempotency keys — only one signal created', async () => {
    const userId = 'concurrent-user-' + Date.now();
    const key = 'concurrent-key-' + Date.now();
    const requests = Array.from({ length: 5 }, () =>
      post({ userId, type: 'click', payload: {} }, { 'idempotency-key': key })
    );
    const results = await Promise.all(requests);

    results.forEach(r => expect(r.statusCode).toBe(201));
    const bodies = results.map(r => JSON.parse(r.body));
    const ids = bodies.map(b => b.id);
    ids.forEach(id => expect(id).toBe(ids[0]));

    const count = db.prepare('SELECT COUNT(*) as c FROM signals WHERE userId = ?').get(userId);
    expect(count.c).toBe(1);
  });

  it('idempotency key persists after simulated restart', async () => {
    const userId = 'persist-user-' + Date.now();
    const key = 'persist-key-' + Date.now();
    const signalId = 'sim-restart-' + Date.now();
    const fakeResponse = { id: signalId, userId, type: 'click', payload: {}, createdAt: Date.now() };
    db.prepare('INSERT OR IGNORE INTO idempotency_keys (key, signal_id, response, created_at) VALUES (?, ?, ?, ?)')
      .run(key, signalId, JSON.stringify(fakeResponse), Date.now());

    const res = await post({ userId, type: 'click', payload: { should: 'be-ignored' } }, { 'idempotency-key': key });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.id).toBe(signalId);
  });
});
