import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';

test('budget reservations use one transaction, lock global before user, and roll back denials', async t => {
  const events: string[] = [];
  let deny: 'global' | 'user' | undefined;
  const dbId = require.resolve('@applytrack/database');
  const previousDb = require.cache[dbId];
  const replacement = new Module(dbId);
  replacement.filename = dbId; replacement.loaded = true;
  replacement.exports = { prisma: {
    $transaction: async (operation: (transaction: { $queryRaw: (parts: TemplateStringsArray, ...values: unknown[]) => Promise<unknown> }) => Promise<void>) => {
      events.push('begin');
      let query = 0;
      try {
        await operation({ $queryRaw: async (parts, ...values) => {
          const scope = ++query === 1 ? 'account' : query === 2 ? 'global' : 'user';
          events.push(scope);
          if (scope === 'account') { assert.ok(parts.join('?').includes('FOR SHARE')); return [{ id: 'account-a' }]; }
          assert.ok(parts.join('?').includes('ON CONFLICT'));
          assert.ok(parts.join('?').includes('RETURNING'));
          assert.ok(values.includes(1500));
          return scope === deny ? [] : [{ requests: 1 }];
        } });
        events.push('commit');
      } catch (error) { events.push('rollback'); throw error; }
    }
  } };
  require.cache[dbId] = replacement;
  const id = require.resolve('./ai-budget.service.js');
  const previous = require.cache[id];
  Reflect.deleteProperty(require.cache, id);
  t.after(() => {
    if (previousDb) require.cache[dbId] = previousDb; else Reflect.deleteProperty(require.cache, dbId);
    if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id);
  });
  const { reserveAiBudget } = require('./ai-budget.service.js') as typeof import('./ai-budget.service.js');
  await reserveAiBudget('account-a', 1500);
  assert.deepEqual(events, ['begin', 'account', 'global', 'user', 'commit']);
  events.length = 0; deny = 'global';
  await assert.rejects(reserveAiBudget('account-a', 1500), /shared AI budget/);
  assert.deepEqual(events, ['begin', 'account', 'global', 'rollback']);
  events.length = 0; deny = 'user';
  await assert.rejects(reserveAiBudget('account-a', 1500), /daily AI allowance/);
  assert.deepEqual(events, ['begin', 'account', 'global', 'user', 'rollback']);
});
