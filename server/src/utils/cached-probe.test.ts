import assert from 'node:assert/strict';
import test from 'node:test';
import { createCachedProbe } from './cached-probe.js';

test('health requests share a probe and refresh only after cache expiry', async t => {
  let now = 1_000;
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  const probe = createCachedProbe(async () => ({ redis: ++calls }), 30_000);
  const first = await Promise.all(Array.from({ length: 100 }, () => probe()));
  assert.equal(calls, 1);
  assert.ok(first.every(value => value.redis === 1));
  now += 29_999;
  assert.deepEqual(await probe(), { redis: 1 });
  now++;
  assert.deepEqual(await probe(), { redis: 2 });
  assert.equal(calls, 2);
});

test('a failed probe clears the pending request and permits recovery', async () => {
  let healthy = false;
  const probe = createCachedProbe(async () => {
    if (!healthy) throw new Error('Unavailable');
    return 'ready';
  }, 30_000);
  await assert.rejects(probe(), /Unavailable/);
  healthy = true;
  assert.equal(await probe(), 'ready');
});
