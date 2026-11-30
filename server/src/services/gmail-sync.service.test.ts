import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';

test('automatic sync is gated across callers; manual sync bypasses cooldown and failures release only their lease', async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const row = { id: 'a', linked: true, gmailLastSyncAt: null as Date | null,
    gmailAutoSyncAttemptAt: null as Date | null, gmailSyncLeaseUntil: null as Date | null, token: null as string | null };
  let syncCalls = 0;
  let redisCalls = 0;
  let fail = false;
  let partial = false;
  let wait: Promise<void> | undefined;
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: {
      $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
        const query = parts.join('?');
        if (query.includes('SELECT')) return [{ ...row }];
        if (query.includes('RETURNING "gmailLastSyncAt"')) {
          if (row.token !== values[1]) return [];
          row.gmailLastSyncAt = new Date(now); row.token = null; row.gmailSyncLeaseUntil = null;
          return [{ gmailLastSyncAt: row.gmailLastSyncAt }];
        }
        assert.ok(query.includes('"isArchived" = false'));
        assert.ok(query.includes('INTERVAL \'15 minutes\''));
        const trigger = values[1];
        const busy = row.gmailSyncLeaseUntil && row.gmailSyncLeaseUntil.getTime() > now;
        const recent = Math.max(row.gmailLastSyncAt?.getTime() || 0, row.gmailAutoSyncAttemptAt?.getTime() || 0) > now - 900_000;
        if (!row.linked || busy || (trigger === 'auto' && recent)) return [];
        row.token = String(values[0]); row.gmailSyncLeaseUntil = new Date(now + 900_000);
        if (trigger === 'auto') row.gmailAutoSyncAttemptAt = new Date(now);
        return [{ id: row.id }];
      },
      $executeRaw: async (_parts: TemplateStringsArray, ...values: unknown[]) => {
        if (row.token === values[1]) { row.token = null; row.gmailSyncLeaseUntil = null; }
        return 1;
      }
    } }],
    ['./gmail.service.js', { gmailService: { syncMailbox: async () => {
      syncCalls++; if (wait) await wait; if (fail) throw new Error('Temporary Gmail error');
      return { syncedCount: 1, message: 'Synced', partial, hasMore: partial };
    } } }],
    ['./redis-cache.service.js', { redisCache: {
      acquireLock: async () => { redisCalls++; return true; }, releaseLock: async () => { redisCalls++; }
    } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier); const previous = require.cache[id]; const replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./gmail-sync.service.js'); const previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { syncGmailForUser } = require('./gmail-sync.service.js') as typeof import('./gmail-sync.service.js');
  let finish = () => {};
  wait = new Promise<void>(resolve => { finish = resolve; });
  const first = syncGmailForUser('a', 'auto');
  const concurrent = await syncGmailForUser('a', 'auto');
  assert.equal(concurrent.reason, 'busy');
  const manualWhileBusy = await syncGmailForUser('a', 'manual');
  assert.equal(manualWhileBusy.reason, 'busy');
  assert.equal(manualWhileBusy.skipped, true);
  assert.equal(syncCalls, 1);
  assert.equal(redisCalls, 1);
  finish(); await first; wait = undefined;
  assert.equal(syncCalls, 1); assert.equal(redisCalls, 2);
  const skipped = await syncGmailForUser('a', 'auto');
  assert.equal(skipped.reason, 'cooldown'); assert.equal(redisCalls, 2);
  await syncGmailForUser('a', 'manual'); assert.equal(syncCalls, 2);
  const previousCompleted = row.gmailLastSyncAt;
  partial = true;
  const unfinished = await syncGmailForUser('a', 'manual');
  assert.equal(unfinished.completedAt, null);
  assert.equal(unfinished.hasMore, true);
  assert.equal(row.gmailLastSyncAt, previousCompleted);
  assert.equal(row.token, null);
  partial = false;
  now += 900_001; fail = true;
  await assert.rejects(syncGmailForUser('a', 'auto'), /Temporary Gmail/);
  assert.equal(row.token, null);
  assert.equal((await syncGmailForUser('a', 'auto')).reason, 'cooldown');
  fail = false; await syncGmailForUser('a', 'manual');
  now += 900_001; fail = true;
  wait = new Promise<void>(resolve => { finish = resolve; });
  const stale = assert.rejects(syncGmailForUser('a', 'auto'), /Temporary Gmail/);
  await Promise.resolve();
  row.token = 'replacement-owner';
  finish(); await stale; wait = undefined;
  assert.equal(row.token, 'replacement-owner');
  row.linked = false;
  await assert.rejects(syncGmailForUser('a', 'auto'), /Connect Gmail/);
});
