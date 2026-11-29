import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import type Redis from 'ioredis';

test('deletion scopes every removal to its owner, quiesces first, and preserves the marker after failure', async t => {
  const events: string[] = [];
  let busy = false; let fail = false; let marker = false;
  const owner = 'owner-account';
  const remove = (name: string, expected: unknown) => async (args: { where: unknown }) => {
    assert.deepEqual(args.where, expected); events.push(name);
    if (fail && name === 'timeline') throw new Error('fixture failure');
    return { count: 1 };
  };
  const transaction = {
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      assert.ok(values.includes(owner)); assert.ok(parts.join('?').includes('FOR UPDATE'));
      events.push(parts.join('?').includes('"User"') ? 'lock-user' : 'lock-applications');
      return [{ id: owner }];
    },
    followUpLog: { deleteMany: remove('followups', { application: { userId: owner } }) },
    savedJob: { deleteMany: remove('saved-jobs', { userId: owner }) },
    timelineEvent: { deleteMany: remove('timeline', { application: { userId: owner } }) },
    application: { deleteMany: remove('applications', { userId: owner }) },
    followUpSetting: { deleteMany: remove('settings', { userId: owner }) },
    pushSubscription: { deleteMany: remove('subscriptions', { userId: owner }) },
    aiUsageCounter: { deleteMany: remove('usage', { scope: `user:${owner}` }) },
    user: { delete: remove('user', { id: owner }) }
  };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: {
      user: {
        updateMany: async (args: { where: { id: string }; data: { deletionRequestedAt?: Date; isArchived?: boolean } }) => {
          assert.equal(args.where.id, owner);
          if (args.data.deletionRequestedAt) { events.push('quiesce'); if (busy) return { count: 0 }; assert.equal(args.data.isArchived, true); marker = true; }
          else events.push('release');
          return { count: 1 };
        },
        findUnique: async () => ({ id: owner, email: 'owner@example.test', encryptedGoogleToken: null, encryptedGithubToken: null, googleWatchExpiry: null })
      },
      $transaction: async (operation: (client: typeof transaction) => Promise<void>) => {
        events.push('begin'); try { await operation(transaction); events.push('commit'); } catch (error) { events.push('rollback'); throw error; }
      }
    } }],
    ['../../services/account-cleanup.service.js', {
      clearAccountRedis: async (_redis: unknown, userId: string) => { assert.equal(userId, owner); assert.equal(marker, true); events.push('redis'); },
      revokeAccountProviders: async () => { events.push('providers'); return true; }
    }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier); const previous = require.cache[id]; const replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./account-deletion.service.js'); const previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { deleteConfirmedAccount } = require('./account-deletion.service.js') as typeof import('./account-deletion.service.js');
  const result = await deleteConfirmedAccount(owner, {} as Redis);
  assert.equal(result.deleted, true); assert.equal(result.providerCleanupIncomplete, true);
  assert.deepEqual(events, ['quiesce','redis','providers','begin','lock-user','lock-applications','saved-jobs','followups','timeline','applications','settings','subscriptions','usage','user','commit']);
  events.length = 0; fail = true;
  await assert.rejects(deleteConfirmedAccount(owner, {} as Redis), /fixture failure/);
  assert.ok(events.includes('rollback')); assert.ok(!events.includes('user')); assert.equal(marker, true); assert.equal(events.at(-1), 'release');
  events.length = 0; busy = true;
  await assert.rejects(deleteConfirmedAccount(owner, {} as Redis), /sync or deletion is running/);
  assert.deepEqual(events, ['quiesce']);
});
