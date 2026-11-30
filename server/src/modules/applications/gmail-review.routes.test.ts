import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import Fastify from 'fastify';

test('Gmail review routes inherit authentication, use the authenticated owner, disable HTTP caching and sanitize unknown errors', async t => {
  const calls: Array<{ owner: string; id?: string; body?: unknown }> = [];
  let failure: Error | null = null;
  class GmailReviewError extends Error { constructor(message: string, public statusCode = 400) { super(message); } }
  class GmailRetrievalError extends Error { constructor(message: string, public statusCode = 400) { super(message); } }
  const empty = async () => ({});
  const stubs: Array<[string, unknown]> = [
    ['./applications.controller.js', { applicationsController: Object.fromEntries(['list', 'getMetrics', 'getById', 'create', 'updateStatus', 'update', 'archive', 'batchArchive', 'syncGmail'].map(name => [name, empty])) }],
    ['../../services/gmail-review.service.js', { GmailReviewError, gmailReviewService: {
      list: async (owner: string) => { calls.push({ owner }); if (failure) throw failure; return { items: [], total: 0, offset: 0, hasMore: false }; },
      resolve: async (owner: string, id: string, body: unknown) => { calls.push({ owner, id, body }); if (failure) throw failure; return { resolved: true, applicationId: null, stageApplied: false, message: 'Ignored' }; }
    } }],
    ['../../services/gmail.service.js', { GmailRetrievalError }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier), previous = require.cache[id], replacement = new Module(id); replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  for (const specifier of ['./applications.routes.js', './gmail-review.controller.js']) {
    const id = require.resolve(specifier), previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const { applicationRoutes } = require('./applications.routes.js') as typeof import('./applications.routes.js');
  const app = Fastify({ logger: false }); t.after(() => app.close());
  app.decorate('authenticate', async (request, reply) => { if (request.headers.authorization !== 'Bearer fixture') { await reply.status(401).send({ success: false, error: 'Unauthorized' }); return; } request.user = { userId: 'owner', email: 'owner@example.test' }; });
  app.decorate('rateLimit', () => async () => {});
  await app.register(applicationRoutes, { prefix: '/applications' });
  assert.equal((await app.inject({ method: 'GET', url: '/applications/gmail-review' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/applications/gmail-review/mail', payload: { action: 'ignore' } })).statusCode, 401);
  assert.equal(calls.length, 0);
  const headers = { authorization: 'Bearer fixture' };
  const list = await app.inject({ method: 'GET', url: '/applications/gmail-review', headers });
  assert.equal(list.statusCode, 200); assert.equal(list.headers['cache-control'], 'no-store'); assert.deepEqual(calls.pop(), { owner: 'owner' });
  const resolved = await app.inject({ method: 'POST', url: '/applications/gmail-review/mail', headers, payload: { action: 'ignore' } });
  assert.equal(resolved.statusCode, 200); assert.equal(resolved.headers['cache-control'], 'no-store'); assert.equal(calls.at(-1)?.owner, 'owner');
  failure = new GmailReviewError('Gmail sync is running.', 409);
  assert.equal((await app.inject({ method: 'POST', url: '/applications/gmail-review/mail', headers, payload: { action: 'ignore' } })).statusCode, 409);
  failure = new Error('private OAuth token and database URI');
  const failed = await app.inject({ method: 'GET', url: '/applications/gmail-review', headers });
  assert.equal(failed.statusCode, 503); assert.equal(failed.body.includes('private'), false); assert.equal(failed.headers['cache-control'], 'no-store');
});
