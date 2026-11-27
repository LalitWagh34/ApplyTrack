import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import Fastify from 'fastify';

test('only successfully queued, verified Gmail notifications wake ingestion', async t => {
  const events: string[] = [];
  let authorized = true;
  let duplicate = false;
  let enqueueFails = false;
  const serviceId = require.resolve('./webhooks.service.js');
  const previousService = require.cache[serviceId];
  const replacement = new Module(serviceId);
  replacement.filename = serviceId;
  replacement.loaded = true;
  replacement.exports = { webhooksService: { dispatchGmailSyncJob: async () => {
    events.push('enqueue');
    if (enqueueFails) throw new Error('Queue unavailable');
    return 'job-id';
  } } };
  require.cache[serviceId] = replacement;
  const controllerId = require.resolve('./webhooks.controller.js');
  const previousController = require.cache[controllerId];
  Reflect.deleteProperty(require.cache, controllerId);
  t.after(() => {
    for (const [id, previous] of [[serviceId, previousService], [controllerId, previousController]] as const) {
      if (previous) require.cache[id] = previous;
      else Reflect.deleteProperty(require.cache, id);
    }
  });
  const { webhooksController } = require('./webhooks.controller.js') as typeof import('./webhooks.controller.js');
  const app = Fastify({ logger: false });
  app.decorate('wakeGmailWorker', () => { events.push('wake'); });
  app.decorate('pubsub', {
    verifyPubSubRequest: () => authorized,
    decodePubSubPayload: <T>() => ({
      data: { emailAddress: 'a@example.test', historyId: '100' } as T,
      messageId: 'fixture', publishTime: '', subscription: ''
    }),
    isMessageDuplicate: async () => duplicate
  });
  app.post('/webhook', webhooksController.handleGooglePubSub.bind(webhooksController));
  t.after(() => app.close());
  const send = () => app.inject({ method: 'POST', url: '/webhook', payload: {} });
  assert.equal((await send()).json().status, 'acknowledged');
  assert.deepEqual(events, ['enqueue', 'wake']);
  events.length = 0;
  duplicate = true;
  assert.equal((await send()).json().status, 'ignored_duplicate');
  assert.deepEqual(events, []);
  authorized = false;
  assert.equal((await send()).statusCode, 403);
  assert.deepEqual(events, []);
  authorized = true;
  duplicate = false;
  enqueueFails = true;
  assert.equal((await send()).json().status, 'error_logged');
  assert.deepEqual(events, ['enqueue']);
});
