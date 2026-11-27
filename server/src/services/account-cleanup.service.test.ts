import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import type Redis from 'ioredis';

test('Redis deletion removes only owned authentication data and queue events without starting workers', async t => {
  for (const [specifier, exports] of [
    ['./crypto.service.js', { cryptoService: {} }],
    ['../config/env.js', { env: {} }],
    ['bullmq', { Queue: class { constructor() { assert.fail('Empty queues must not allocate queue connections'); } } }]
  ] as Array<[string, unknown]>) {
    const id = require.resolve(specifier); const previous = require.cache[id]; const replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./account-cleanup.service.js'); const previous = require.cache[id];
  Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { clearAccountRedis } = require('./account-cleanup.service.js') as typeof import('./account-cleanup.service.js');
  const values = new Map([
    ['auth:exchange:owned', JSON.stringify({ userId: 'owner' })],
    ['auth:exchange:other', JSON.stringify({ userId: 'other' })],
    ['auth:oauth-state:owned', JSON.stringify({ provider: 'google', purpose: 'delete', userId: 'owner' })],
    ['auth:oauth-state:ordinary', 'google'],
    ['auth:delete-proof:owned', 'owner'], ['auth:delete-proof:other', 'other']
  ]);
  const removed: string[] = [];
  const events: string[] = [];
  const redis = {
    scan: async (_cursor: string, _match: string, pattern: string) => ['0',
      [...values.keys()].filter(key => key.startsWith(pattern.slice(0, -1)))],
    get: async (key: string) => values.get(key) || null,
    del: async (...keys: string[]) => { removed.push(...keys); for (const key of keys) values.delete(key); return keys.length; },
    xrange: async () => [
      ['1-0', ['event', 'completed', 'jobId', 'gmail-owner@example.test-123']],
      ['2-0', ['event', 'completed', 'jobId', 'gmail-other@example.test-123']],
      ['3-0', ['event', 'completed', 'jobId', 'gmail-owner@example.test-123-extra']]
    ],
    xdel: async (key: string, ...ids: string[]) => { assert.equal(key, 'bull:gmail-ingest-queue:events'); events.push(...ids); return ids.length; }
  } as unknown as Redis;
  await clearAccountRedis(redis, 'owner', 'owner@example.test');
  assert.deepEqual(events, ['1-0']);
  assert.ok(removed.includes('auth:exchange:owned'));
  assert.ok(removed.includes('auth:oauth-state:owned'));
  assert.ok(removed.includes('auth:delete-proof:owned'));
  assert.ok(removed.includes('lock:sync:owner'));
  assert.ok(removed.includes('rate-limit:account-delete:owner'));
  assert.deepEqual([...values.keys()], ['auth:exchange:other', 'auth:oauth-state:ordinary', 'auth:delete-proof:other']);
  assert.ok(removed.every(key => !key.includes('other')));
});
