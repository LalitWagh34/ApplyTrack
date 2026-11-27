import assert from 'node:assert/strict';
import Module from 'node:module';
import test, { TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

function setup(t: TestContext, watch: () => Promise<void>, validState = true, mode = 'push') {
  const events: string[] = [];
  let expiry: string | null = null;
  const stubs: Array<[string, unknown]> = [
    ['./auth.service.js', { authService: {
      consumeOAuthContext: async () => validState ? { provider: 'google' } : null,
      handleGoogleCallback: async () => {
        events.push('save-google-connection');
        return { userId: 'account-a', email: 'a@example.test' };
      },
      createAuthExchangeCode: async () => { events.push('exchange'); return 'fixture-code'; },
      getUserProfile: async () => ({ id: 'account-a', hasGoogleLinked: true, googleWatchExpiry: expiry })
    } }],
    ['../../config/env.js', { env: { CLIENT_URL: 'http://client.test', GMAIL_SYNC_MODE: mode } }],
    ['../../services/gmail.service.js', { gmailService: { setupWatch: async () => {
      events.push('watch-start');
      await watch();
      expiry = '2030-01-01T00:00:00.000Z';
      events.push('watch-persisted');
    } } }]
  ];
  for (const [specifier, exports] of stubs) {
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
  }
  const id = require.resolve('./auth.controller.js');
  const previous = require.cache[id];
  Reflect.deleteProperty(require.cache, id);
  t.after(() => {
    if (previous) require.cache[id] = previous;
    else Reflect.deleteProperty(require.cache, id);
  });
  const { authController } = require('./auth.controller.js') as typeof import('./auth.controller.js');
  const app = Fastify({ logger: false });
  app.decorate('redis', {} as FastifyInstance['redis']);
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    '/callback', authController.googleCallback.bind(authController));
  app.get('/me', async (request, reply) => {
    request.user = { userId: 'account-a', email: 'a@example.test' };
    return authController.getMe(request, reply);
  });
  t.after(() => app.close());
  return { app, events };
}

test('Google callback persists watch state before redirect and the next profile reflects it', async t => {
  let completeWatch = () => {};
  const pendingWatch = new Promise<void>(resolve => { completeWatch = resolve; });
  const { app, events } = setup(t, () => pendingWatch);
  let redirected = false;
  const response = app.inject({ url: '/callback?code=fixture&state=valid' }).then(value => {
    redirected = true;
    return value;
  });
  await app.ready();
  await setImmediate();
  assert.deepEqual(events, ['save-google-connection', 'watch-start']);
  assert.equal(redirected, false);
  completeWatch();
  const callback = await response;
  assert.equal(callback.statusCode, 302);
  assert.equal(callback.headers.location, 'http://client.test/?auth_code=fixture-code');
  assert.deepEqual(events, ['save-google-connection', 'watch-start', 'watch-persisted', 'exchange']);
  const profile = (await app.inject({ url: '/me' })).json().data;
  assert.equal(profile.hasGoogleLinked, true);
  assert.equal(profile.googleWatchExpiry, '2030-01-01T00:00:00.000Z');
});

test('watch failure preserves login and reports a separate automatic-tracking warning', async t => {
  const { app, events } = setup(t, async () => { throw new Error('Private provider error'); });
  const callback = await app.inject({ url: '/callback?code=fixture&state=valid' });
  assert.equal(callback.statusCode, 302);
  assert.equal(callback.headers.location, 'http://client.test/?auth_code=fixture-code&gmail_watch=failed');
  assert.deepEqual(events, ['save-google-connection', 'watch-start', 'exchange']);
  const profile = (await app.inject({ url: '/me' })).json().data;
  assert.equal(profile.hasGoogleLinked, true);
  assert.equal(profile.googleWatchExpiry, null);
});

test('invalid OAuth state never saves a connection or starts a watch', async t => {
  const { app, events } = setup(t, async () => {}, false);
  const callback = await app.inject({ url: '/callback?code=fixture&state=invalid' });
  assert.match(String(callback.headers.location), /error=Invalid/);
  assert.deepEqual(events, []);
});

test('activity-mode Google login never creates or renews a Gmail watch', async t => {
  const { app, events } = setup(t, async () => assert.fail('Activity login must not start a watch'), true, 'activity');
  const callback = await app.inject({ url: '/callback?code=fixture&state=valid' });
  assert.equal(callback.headers.location, 'http://client.test/?auth_code=fixture-code');
  assert.deepEqual(events, ['save-google-connection', 'exchange']);
});
