import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { hasDueWork, startPeriodicWorker, startQueueWorker } from './worker-lifecycle.js';

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

test('maintenance starts only for runnable jobs, stalled recovery, or a due delayed job', async () => {
  let next: string[] = [];
  let delayedChecks = 0;
  const now = 1_800_000_000_000;
  const queue = {
    getJobCounts: async (...types: string[]) => {
      assert.deepEqual(types, ['wait', 'active', 'prioritized']);
      return {};
    },
    toKey: (type: string) => `bull:maintenance:${type}`,
    client: Promise.resolve({
      zrange: async (key: string, start: number, end: number, options?: { WITHSCORES?: boolean }) => {
        assert.deepEqual([key, start, end, options], ['bull:maintenance:delayed', 0, 0, { WITHSCORES: true }]);
        delayedChecks++;
        return next;
      }
    })
  };
  assert.equal(await hasDueWork(queue, now), false);
  for (const state of ['wait', 'active', 'prioritized']) {
    assert.equal(await hasDueWork({ ...queue, getJobCounts: async () => ({ [state]: 1 }) }, now), true);
  }
  assert.equal(delayedChecks, 1);
  // Both legacy repeatables and job schedulers persist their next occurrence
  // in this delayed set. Inspect only the earliest score, not whole job bodies.
  next = ['future-repeat', String((now + 1) * 4096)];
  assert.equal(await hasDueWork(queue, now), false);
  next = ['due-retry', String(now * 4096 + 4095)];
  assert.equal(await hasDueWork(queue, now), true);
  next = ['overdue-repeat', String((now - 1) * 4096)];
  assert.equal(await hasDueWork(queue, now), true);
  await assert.rejects(hasDueWork({
    ...queue, getJobCounts: async () => { throw new Error('Redis unavailable'); }
  }), /Redis unavailable/);
});

class FakeWorker extends EventEmitter {
  closes = 0;
  finish: () => void = () => {};
  private finished = new Promise<void>(resolve => { this.finish = resolve; });
  async close(): Promise<void> {
    this.closes++;
    await this.finished;
  }
}

test('maintenance starts immediately, waits for active work, restarts, and cancels on shutdown', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const workers: FakeWorker[] = [];
  const service = startPeriodicWorker(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  }, 300_000, error => assert.fail(String(error)));
  await Promise.resolve();
  assert.equal(workers.length, 1);
  workers[0].emit('drained');
  workers[0].emit('drained');
  t.mock.timers.tick(600_000);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].closes, 1);
  workers[0].finish();
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(299_999);
  assert.equal(workers.length, 1);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(workers.length, 2);
  workers[1].emit('drained');
  const shutdown = service.close();
  workers[1].finish();
  await shutdown;
  t.mock.timers.tick(600_000);
  assert.equal(workers.length, 2);
  await service.close();
  assert.equal(workers[1].closes, 1);
});

test('shutdown closes an active maintenance worker and clears an idle wakeup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const idle of [false, true]) {
    const worker = new FakeWorker();
    let starts = 0;
    const service = startPeriodicWorker(() => { starts++; return worker; }, 300_000, error => assert.fail(String(error)));
    await Promise.resolve();
    if (idle) worker.emit('drained');
    worker.finish();
    await Promise.resolve();
    await Promise.resolve();
    await service.close();
    t.mock.timers.tick(600_000);
    assert.equal(starts, 1);
    assert.equal(worker.closes, 1);
  }
});

test('empty maintenance scans never allocate workers and discover work added later', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let due = false;
  let scans = 0;
  let starts = 0;
  const worker = new FakeWorker();
  const service = startPeriodicWorker(() => { starts++; return worker; }, 300_000,
    error => assert.fail(String(error)), async () => { scans++; return due; });
  await flush();
  for (let i = 0; i < 12; i++) {
    t.mock.timers.tick(300_000);
    await flush();
  }
  assert.equal(scans, 13);
  assert.equal(starts, 0);
  due = true;
  t.mock.timers.tick(300_000);
  await flush();
  assert.equal(starts, 1);
  worker.finish();
  await service.close();
});

test('Redis inspection errors retry on the interval without allocating a worker', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const errors: unknown[] = [];
  let starts = 0;
  let healthy = false;
  const worker = new FakeWorker();
  const service = startPeriodicWorker(() => { starts++; return worker; }, 300_000,
    error => errors.push(error), async () => {
      if (!healthy) throw new Error('Redis unavailable');
      return true;
    });
  await flush();
  assert.equal(errors.length, 1);
  assert.equal(starts, 0);
  healthy = true;
  t.mock.timers.tick(300_000);
  await flush();
  assert.equal(starts, 1);
  worker.finish();
  await service.close();
});

test('shutdown waits for an in-flight scan and prevents it from starting a worker', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let resolveScan: (due: boolean) => void = () => {};
  const inspection = new Promise<boolean>(resolve => { resolveScan = resolve; });
  let starts = 0;
  const service = startPeriodicWorker(() => { starts++; return new FakeWorker(); }, 300_000,
    error => assert.fail(String(error)), () => inspection);
  const close = service.close();
  resolveScan(true);
  await close;
  t.mock.timers.tick(600_000);
  assert.equal(starts, 0);
  await service.close();
});

test('failed worker close is reported without spawning overlapping replacements', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = new EventEmitter();
  const failure = new Error('Close failed');
  let starts = 0;
  const errors: unknown[] = [];
  const service = startPeriodicWorker(() => {
    starts++;
    return Object.assign(worker, { close: async () => { throw failure; } });
  }, 300_000, error => errors.push(error));
  await Promise.resolve();
  worker.emit('drained');
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(600_000);
  assert.equal(starts, 1);
  assert.deepEqual(errors, [failure]);
  await assert.rejects(service.close(), failure);
});

test('webhook wakes coalesce and a wake during graceful close is not lost', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let due = false;
  const workers: FakeWorker[] = [];
  const service = startPeriodicWorker(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  }, 300_000, error => assert.fail(String(error)), async () => due);
  await flush();
  assert.equal(workers.length, 0);
  due = true;
  for (let i = 0; i < 10; i++) service.wake();
  await flush();
  assert.equal(workers.length, 1);
  due = false;
  workers[0].emit('drained');
  due = true;
  service.wake();
  await flush();
  assert.equal(workers.length, 1);
  workers[0].finish();
  await flush();
  assert.equal(workers.length, 2);
  workers[1].finish();
  await service.close();
  service.wake();
  t.mock.timers.tick(600_000);
  await flush();
  assert.equal(workers.length, 2);
});

test('a webhook arriving during an empty inspection triggers another inspection', async () => {
  let resolveFirst: (due: boolean) => void = () => {};
  const first = new Promise<boolean>(resolve => { resolveFirst = resolve; });
  let inspections = 0;
  let starts = 0;
  const worker = new FakeWorker();
  const service = startPeriodicWorker(() => { starts++; return worker; }, 300_000,
    error => assert.fail(String(error)), () => ++inspections === 1 ? first : Promise.resolve(true));
  service.wake();
  resolveFirst(false);
  await flush();
  assert.equal(inspections, 2);
  assert.equal(starts, 1);
  worker.finish();
  await service.close();
});

test('known delayed jobs and post-drain retries wake at their due time', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  let dueAt = now + 3000;
  const workers: FakeWorker[] = [];
  const queue = {
    getJobCounts: async () => ({}),
    toKey: (type: string) => type,
    client: Promise.resolve({ zrange: async () => ['retry', String(dueAt * 4096)] })
  };
  const service = startQueueWorker(queue, () => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  }, 12 * 60 * 60 * 1000, error => assert.fail(String(error)));
  await flush();
  now += 2999;
  t.mock.timers.tick(2999);
  await flush();
  assert.equal(workers.length, 0);
  now++;
  t.mock.timers.tick(1);
  await flush();
  assert.equal(workers.length, 1);
  dueAt = now + 5000;
  workers[0].emit('failed');
  workers[0].emit('drained');
  workers[0].finish();
  await flush();
  now += 5000;
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(workers.length, 2);
  workers[1].finish();
  await service.close();
});

test('persistently active jobs cannot cause a drain-close-restart command storm', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  let inspections = 0;
  const workers: FakeWorker[] = [];
  const queue = {
    getJobCounts: async () => { inspections++; return { active: 1 }; },
    toKey: (type: string) => type,
    client: Promise.resolve({ zrange: async () => [] as string[] })
  };
  const service = startQueueWorker(queue, () => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  }, 300_000, error => assert.fail(String(error)));
  await flush();
  for (const delay of [30_000, 60_000, 120_000, 240_000, 300_000, 300_000]) {
    const current = workers.at(-1)!;
    current.emit('drained');
    current.finish();
    await flush();
    const before = workers.length;
    const scans = inspections;
    for (let i = 0; i < 20; i++) service.wake();
    await flush();
    assert.equal(workers.length, before);
    assert.equal(inspections, scans);
    now += delay - 1;
    t.mock.timers.tick(delay - 1);
    await flush();
    assert.equal(workers.length, before);
    now++;
    t.mock.timers.tick(1);
    await flush();
    assert.equal(workers.length, before + 1);
  }
  workers.at(-1)!.emit('completed');
  workers.at(-1)!.emit('drained');
  workers.at(-1)!.finish();
  await flush();
  // Actual progress resets backoff, so a new runnable job starts immediately.
  assert.equal(workers.length, 8);
  workers.at(-1)!.finish();
  await service.close();
});

test('empty maintenance queues inspect only at startup and the twelve-hour fallback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let inspections = 0;
  const queue = {
    getJobCounts: async () => { inspections++; return {}; },
    toKey: (type: string) => type,
    client: Promise.resolve({ zrange: async () => [] as string[] })
  };
  const service = startQueueWorker(queue, () => assert.fail('empty queue allocated a worker'),
    12 * 60 * 60 * 1000, error => assert.fail(String(error)));
  await flush();
  assert.equal(inspections, 1);
  t.mock.timers.tick(12 * 60 * 60 * 1000 - 1);
  await flush();
  assert.equal(inspections, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(inspections, 2);
  await service.close();
});
