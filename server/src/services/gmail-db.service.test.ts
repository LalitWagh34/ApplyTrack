import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createGmailDatabaseLimiter } from './gmail-db.service.js';

test('concurrent Gmail work runs FIFO with at most two active database operations', async () => {
  const run = createGmailDatabaseLimiter();
  let active = 0;
  let maximum = 0;
  const order: number[] = [];
  const results = await Promise.all(Array.from({ length: 20 }, (_, index) => run(async () => {
    active++;
    maximum = Math.max(maximum, active);
    order.push(index);
    await setImmediate();
    active--;
    return index;
  })));
  assert.equal(maximum, 2);
  assert.equal(active, 0);
  assert.deepEqual(order, Array.from({ length: 20 }, (_, index) => index));
  assert.deepEqual(results, order);
});

test('failed and synchronously throwing operations release slots without replaying writes', async () => {
  const run = createGmailDatabaseLimiter(1);
  let calls = 0;
  const results = await Promise.allSettled([
    run(async () => { calls++; throw new Error('Database unavailable'); }),
    run((): Promise<void> => { calls++; throw new Error('Synchronous failure'); }),
    run(async () => { calls++; return 'recovered'; })
  ]);
  assert.equal(calls, 3);
  assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected', 'fulfilled']);
  assert.deepEqual(results[2], { status: 'fulfilled', value: 'recovered' });
  assert.equal(await run(async () => 'still available'), 'still available');
});

test('invalid concurrency fails immediately', () => {
  for (const value of [0, -1, 1.5, NaN]) {
    assert.throws(() => createGmailDatabaseLimiter(value), RangeError);
  }
});
