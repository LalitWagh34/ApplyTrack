import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { isTrustedPushEndpoint, pushSubscriptionSchema } from './notifications.schemas.js';

test('only browser push-service HTTPS endpoints and correctly shaped keys are accepted', () => {
  for (const url of ['https://fcm.googleapis.com/wp/fixture', 'https://updates.push.services.mozilla.com/wpush/v2/fixture', 'https://web.push.apple.com/fixture', 'https://device.notify.windows.com/fixture']) assert.equal(isTrustedPushEndpoint(url), true);
  for (const url of ['https://127.0.0.1/private', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.attacker.example/x', 'https://user:pass@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://169.254.169.254/x']) assert.equal(isTrustedPushEndpoint(url), false);
  assert.equal(pushSubscriptionSchema.safeParse({ endpoint: 'https://fcm.googleapis.com/x', keys: {} }).success, false);
});

test('push dispatch respects opt-outs, skips legacy unsafe subscriptions, and disables only owned endpoints', async t => {
  let enabled = true, owner = 'account-a', sent = 0, active = true;
  const changes: Array<{ where: { endpoint: string; userId: string }; data: unknown }> = [];
  const keys = { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 5).toString('base64url') };
  const endpoint = 'https://fcm.googleapis.com/wp/fixture';
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: {
      user: { findUnique: async () => ({ preferences: { notificationsEnabled: enabled } }) },
      pushSubscription: {
        findMany: async () => [{ endpoint, keys }, { endpoint: 'https://127.0.0.1/private', keys }, { endpoint: endpoint + 'disabled', keys: { disabled: true } }],
        findUnique: async () => ({ userId: owner, keys: active ? keys : { disabled: true } }),
        update: async () => ({}),
        updateMany: async (args: { where: { endpoint: string; userId: string }; data: unknown }) => { changes.push(args); if (args.where.userId === owner) active = false; return { count: 1 }; }
      }
    } }],
    ['../../config/env.js', { env: { VAPID_PUBLIC_KEY: 'fixture-public', VAPID_PRIVATE_KEY: 'fixture-private' } }],
    ['web-push', { setVapidDetails() {}, sendNotification: async () => { sent++; } }]
  ];
  for (const [name, exports] of stubs) {
    const id = require.resolve(name), old = require.cache[id]; const item = new Module(id); item.filename = id; item.loaded = true; item.exports = exports; require.cache[id] = item;
    t.after(() => old ? require.cache[id] = old : Reflect.deleteProperty(require.cache, id));
  }
  const id = require.resolve('./notifications.service.js'); Reflect.deleteProperty(require.cache, id); t.after(() => { Reflect.deleteProperty(require.cache, id); });
  const { notificationsService } = require('./notifications.service.js') as typeof import('./notifications.service.js');
  assert.equal(await notificationsService.isSubscribed('account-a', endpoint), true);
  assert.equal(await notificationsService.isSubscribed('account-b', endpoint), false);
  await notificationsService.sendPushToUser('account-a', { title: 'Fixture', body: 'Fixture' }); assert.equal(sent, 1);
  enabled = false; await notificationsService.sendPushToUser('account-a', { title: 'Fixture', body: 'Fixture' }); assert.equal(sent, 1);
  await notificationsService.removeSubscription('account-a', endpoint); assert.deepEqual(changes[0], { where: { endpoint, userId: 'account-a' }, data: { keys: { disabled: true } } });
  assert.equal(await notificationsService.isSubscribed('account-a', endpoint), false);
  owner = 'account-b'; await assert.rejects(notificationsService.saveSubscription('account-a', { endpoint, keys }), /another account/);
});
