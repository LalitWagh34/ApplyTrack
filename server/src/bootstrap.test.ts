import assert from 'node:assert/strict';
import Module from 'node:module';
import test, { TestContext } from 'node:test';
import Fastify from 'fastify';

function setup(t: TestContext, enabled: boolean, failingWorker = false, mode: 'activity' | 'push' = 'push') {
  const events: string[] = [];
  const wakes: string[] = [];
  const app = Fastify({ logger: false });
  // Exercise real Fastify hook registration and close semantics without
  // binding a port, opening Redis, reading .env, or connecting to PostgreSQL.
  t.mock.method(app, 'listen', async () => {
    await app.ready();
    return 'http://local-test';
  });
  t.after(async () => { await app.close(); });

  const stub = (specifier: string, exports: unknown) => {
    const id = require.resolve(specifier);
    const previous = require.cache[id];
    const replacement = new Module(id);
    replacement.filename = id;
    replacement.loaded = true;
    replacement.exports = exports;
    require.cache[id] = replacement;
    t.after(() => {
      if (previous) require.cache[id] = previous;
      else Reflect.deleteProperty(require.cache, id);
    });
  };
  stub('./config/env.js', { env: { WORKERS_ENABLED: enabled, GMAIL_SYNC_MODE: mode, NODE_ENV: 'test', PORT: 0 } });
  stub('./app.js', { buildApp: async () => app });
  stub('./config/bullmq.js', {
    allQueues: [0, 1, 2].map(index => ({ close: async () => { events.push(`queue-${index}`); } })),
    queueConnection: {
      status: 'ready',
      quit: async () => { events.push('quit'); },
      disconnect: () => { events.push('disconnect'); }
    },
    scheduleDailyWatchRenewal: async () => { events.push('schedule'); }
  });
  for (const [file, factory, name] of [
    ['email-ingest', 'initEmailIngestWorker', 'email'],
    ['watch-renewal', 'initWatchRenewalWorker', 'watch'],
    ['followup-cron', 'initFollowUpCronWorker', 'followup']
  ]) {
    stub(`./queues/${file}.worker.js`, {
      [factory]: () => {
        events.push(`start-${name}`);
        return {
          wake: () => { wakes.push(name); },
          close: async () => {
            events.push(`close-${name}`);
            if (failingWorker && name === 'email') throw new Error('Worker close failed');
          }
        };
      }
    });
  }
  const bootstrapId = require.resolve('./bootstrap.js');
  const previousBootstrap = require.cache[bootstrapId];
  Reflect.deleteProperty(require.cache, bootstrapId);
  t.after(() => {
    if (previousBootstrap) require.cache[bootstrapId] = previousBootstrap;
    else Reflect.deleteProperty(require.cache, bootstrapId);
  });
  const entrypoint = require('./bootstrap.js') as typeof import('./bootstrap.js');
  return { events, wakes, app, ...entrypoint };
}

test('disabled workers start no background processing and shutdown closes queue connections', async t => {
  const { events, app, wakes, bootstrap, shutdown } = setup(t, false);
  const listeners = process.listenerCount('SIGTERM');
  await bootstrap();
  assert.deepEqual(events, []);
  app.wakeGmailWorker();
  assert.deepEqual(wakes, []);
  await shutdown();
  assert.deepEqual(events, ['queue-0', 'queue-1', 'queue-2', 'quit']);
  assert.equal(process.listenerCount('SIGTERM'), listeners);
  await shutdown();
});

test('application close stops every enabled worker before queues and the shared socket', async t => {
  const { events, wakes, app, bootstrap } = setup(t, true);
  await bootstrap();
  assert.deepEqual(events, ['start-email', 'start-watch', 'start-followup', 'schedule']);
  assert.deepEqual(wakes, ['watch']);
  app.wakeGmailWorker();
  assert.deepEqual(wakes, ['watch', 'email']);
  await app.close();
  assert.deepEqual(events.slice(4), [
    'close-email', 'close-watch', 'close-followup', 'queue-0', 'queue-1', 'queue-2', 'quit'
  ]);
});

test('a worker close failure still closes other workers, queues, and the shared socket', async t => {
  const { events, app, bootstrap } = setup(t, true, true);
  await bootstrap();
  await assert.rejects(app.close(), /Failed to close queue resources/);
  assert.deepEqual(events.slice(4), [
    'close-email', 'close-watch', 'close-followup', 'queue-0', 'queue-1', 'queue-2', 'quit'
  ]);
});

test('activity mode never starts or closes queue connections even with legacy workers enabled', async t => {
  const { app, events, wakes, bootstrap } = setup(t, true, false, 'activity');
  await bootstrap();
  app.wakeGmailWorker();
  assert.deepEqual(events, []);
  assert.deepEqual(wakes, []);
  await app.close();
  assert.deepEqual(events, []);
});
