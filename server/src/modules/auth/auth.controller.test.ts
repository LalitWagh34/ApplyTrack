import assert from 'node:assert/strict';
import Module from 'node:module';
import test, { TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

function setup(t: TestContext, watch: () => Promise<void>, validState = true, mode = 'push', purpose: 'gmail-connect' | 'sign-in' = 'gmail-connect', failConnection = false) {
  const events: string[] = [];
  const exchangeState = { failure: '', used: false };
  let expiry: string | null = null;
  const stubs: Array<[string, unknown]> = [
    ['./auth.service.js', { authService: {
      consumeOAuthContext: async () => validState ? { provider: 'google', ...(purpose === 'gmail-connect' ? { purpose, userId: 'account-a' } : {}) } : null,
      handleGoogleCallback: async () => {
        events.push('identity-login');
        return { userId: 'account-a', email: 'a@example.test' };
      },
      connectGmail: async () => {
        if (failConnection) throw new Error('Provider denied Gmail scope');
        events.push('save-google-connection');
      },
      createGmailConnectionResult: async (_redis: unknown, result: { connected: boolean; message: string }) => {
        events.push(result.connected ? 'connected-result' : 'failed-result');
        if (result.message.includes('Automatic tracking')) events.push('watch-warning');
        return 'fixture-result';
      },
      createAuthExchangeCode: async () => { events.push('exchange'); return 'fixture-code'; },
      consumeAuthExchangeCode: async () => {
        if (exchangeState.failure === 'redis') throw new Error('private Redis credentials');
        if (exchangeState.failure === 'expired' || exchangeState.used) return null;
        exchangeState.used = true;
        return { userId: 'account-a', email: 'a@example.test' };
      },
      sessionAccountExists: async () => {
        if (exchangeState.failure === 'database') throw new Error('private database credentials');
        return true;
      },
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
  app.decorate('jwt', { sign: () => 'fixture-session-token' } as unknown as FastifyInstance['jwt']);
  app.post<{ Body: { code: string } }>('/exchange', authController.exchangeCode.bind(authController));
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    '/callback', authController.googleCallback.bind(authController));
  app.get('/me', async (request, reply) => {
    request.user = { userId: 'account-a', email: 'a@example.test' };
    return authController.getMe(request, reply);
  });
  t.after(() => app.close());
  return { app, events, exchangeState };
}

test('exchange reports database/store outages separately from expiry and never accepts a replay', async t => {
  const { app, exchangeState } = setup(t, async () => {});
  const exchange = () => app.inject({ method: 'POST', url: '/exchange', payload: { code: 'fixture' } });
  exchangeState.failure = 'redis';
  let result = await exchange();
  assert.equal(result.statusCode, 503);
  assert.equal(result.json().code, 'AUTH_SERVICE_UNAVAILABLE');
  assert.equal(result.body.includes('private'), false);
  exchangeState.failure = 'database';
  result = await exchange();
  assert.equal(result.statusCode, 503);
  assert.equal(result.json().code, 'AUTH_DATABASE_UNAVAILABLE');
  assert.equal(result.body.includes('private'), false);
  exchangeState.failure = '';
  result = await exchange();
  assert.equal(result.statusCode, 401);
  assert.equal(result.json().code, 'AUTH_CODE_EXPIRED');
  exchangeState.used = false;
  result = await exchange();
  assert.equal(result.statusCode, 200);
  assert.equal(result.json().data.token, 'fixture-session-token');
  assert.equal((await exchange()).statusCode, 401);
});

test('explicit Gmail callback persists watch state before redirect without replacing the application session', async t => {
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
  assert.equal(callback.headers.location, 'http://client.test/profile?gmail_result=fixture-result');
  assert.deepEqual(events, ['save-google-connection', 'watch-start', 'watch-persisted', 'connected-result']);
  const profile = (await app.inject({ url: '/me' })).json().data;
  assert.equal(profile.hasGoogleLinked, true);
  assert.equal(profile.googleWatchExpiry, '2030-01-01T00:00:00.000Z');
});

test('watch failure preserves Gmail connection and reports a separate automatic-tracking warning', async t => {
  const { app, events } = setup(t, async () => { throw new Error('Private provider error'); });
  const callback = await app.inject({ url: '/callback?code=fixture&state=valid' });
  assert.equal(callback.statusCode, 302);
  assert.equal(callback.headers.location, 'http://client.test/profile?gmail_result=fixture-result');
  assert.deepEqual(events, ['save-google-connection', 'watch-start', 'connected-result', 'watch-warning']);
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

test('activity-mode Gmail connection never creates or renews a Gmail watch', async t => {
  const { app, events } = setup(t, async () => assert.fail('Activity login must not start a watch'), true, 'activity');
  const callback = await app.inject({ url: '/callback?code=fixture&state=valid' });
  assert.equal(callback.headers.location, 'http://client.test/profile?gmail_result=fixture-result');
  assert.deepEqual(events, ['save-google-connection', 'connected-result']);
});

test('basic sign-in does not save a Gmail connection or start a watch, even in push mode', async t => {
  const { app, events } = setup(t, async () => assert.fail('Identity login must not start a watch'), true, 'push', 'sign-in');
  const response = await app.inject({ url: '/callback?code=fixture&state=valid' });
  assert.equal(response.headers.location, 'http://client.test/?auth_code=fixture-code');
  assert.deepEqual(events, ['identity-login', 'exchange']);
});

test('cancelled Gmail consent consumes state and returns an inline result without creating a session', async t => {
  const { app, events } = setup(t, async () => assert.fail('Cancelled consent must not start a watch'));
  const response = await app.inject({ url: '/callback?error=access_denied&state=valid' });
  assert.equal(response.headers.location, 'http://client.test/profile?gmail_result=fixture-result');
  assert.deepEqual(events, ['failed-result']);
});

test('failed Gmail authorization produces connection feedback without a new session or watch', async t => {
  const { app, events } = setup(t, async () => assert.fail('Failed connection must not start a watch'), true, 'push', 'gmail-connect', true);
  const response = await app.inject({ url: '/callback?code=fixture&state=valid' });
  assert.equal(response.headers.location, 'http://client.test/profile?gmail_result=fixture-result');
  assert.deepEqual(events, ['failed-result']);
});
