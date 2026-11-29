import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';

test('health uses no database or Redis commands; readiness shares probes and reports failures', async t => {
  let databaseCalls = 0;
  let redisCalls = 0;
  let fail = false;
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const noopPlugin = fp(async () => {});
  const stubs: Array<[string, unknown]> = [
    ['./config/env.js', { env: { NODE_ENV: 'test', CLIENT_URL: 'http://local-test', GMAIL_SYNC_MODE: 'activity', WORKERS_ENABLED: true } }],
    ['./config/logger.js', { loggerConfig: false }],
    ['./plugins/prisma.plugin.js', { default: fp(async (app: FastifyInstance) => {
      app.decorate('prisma', { $queryRaw: async () => {
        databaseCalls++;
        if (fail) throw new Error('Database unavailable');
        return [{ value: 1 }];
      } } as unknown as FastifyInstance['prisma']);
    }) }],
    ['./plugins/redis.plugin.js', { default: fp(async (app: FastifyInstance) => {
      app.decorate('redis', { ping: async () => {
        redisCalls++;
        if (fail) throw new Error('Redis unavailable');
        return 'PONG';
      } } as unknown as FastifyInstance['redis']);
    }) }],
    ...['jwt', 'pubsub', 'rate-limit'].map(name => [`./plugins/${name}.plugin.js`, { default: noopPlugin }] as [string, unknown]),
    ...[
      ['auth', 'authRoutes'], ['applications', 'applicationRoutes'], ['webhooks', 'webhookRoutes'],
      ['followups', 'followUpRoutes'], ['profile', 'profileRoutes'], ['notifications', 'notificationRoutes'], ['ai', 'aiRoutes'], ['saved-jobs', 'savedJobRoutes']
    ].map(([name, exported]) => [`./modules/${name}/${name}.routes.js`, { [exported]: async () => {} }] as [string, unknown])
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier);
    const previous = require.cache[id];
    const replacement = new Module(id);
    replacement.filename = id;
    replacement.loaded = true;
    replacement.exports = { __esModule: true, ...exports as object };
    require.cache[id] = replacement;
    t.after(() => {
      if (previous) require.cache[id] = previous;
      else Reflect.deleteProperty(require.cache, id);
    });
  }
  const appId = require.resolve('./app.js');
  const previous = require.cache[appId];
  Reflect.deleteProperty(require.cache, appId);
  t.after(() => {
    if (previous) require.cache[appId] = previous;
    else Reflect.deleteProperty(require.cache, appId);
  });
  const { buildApp } = require('./app.js') as typeof import('./app.js');
  const app = await buildApp();
  t.after(() => app.close());
  for (const url of ['/health', '/api/v1/health']) {
    for (let i = 0; i < 10; i++) {
      const response = await app.inject({ url });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().status, 'ok');
      assert.equal(response.json().gmailSyncMode, 'activity');
      assert.equal(response.json().backgroundWorkers, false);
      assert.equal(response.json().dependencies, undefined);
    }
  }
  assert.deepEqual([databaseCalls, redisCalls], [0, 0]);
  const responses = await Promise.all(['/ready', '/api/v1/ready', '/ready'].map(url => app.inject({ url })));
  assert.ok(responses.every(response => response.statusCode === 200));
  assert.deepEqual([databaseCalls, redisCalls], [1, 1]);
  fail = true;
  now += 30_001;
  const unavailable = await app.inject({ url: '/ready' });
  assert.equal(unavailable.statusCode, 503);
  assert.deepEqual(unavailable.json().dependencies, { database: 'error', redis: 'error' });
  assert.equal((await app.inject({ url: '/health' })).statusCode, 200);
  assert.deepEqual([databaseCalls, redisCalls], [2, 2]);
});
