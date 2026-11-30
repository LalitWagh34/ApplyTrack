import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';

test('application reads and edits use PostgreSQL without Redis caching or invalidation', async t => {
  const queries: unknown[] = [];
  const row = {
    id: 'application-a', companyName: 'vault:Acme', roleTitle: 'vault:Engineer',
    notes: 'vault:TypeScript', salaryRange: null, jobUrl: null, location: null,
    status: 'APPLIED', nextFollowUpDate: null
  };
  let cacheCalls = 0;
  const writes: Array<Record<string, unknown>> = [];
  const forbiddenCacheCall = () => { cacheCalls++; throw new Error('Redis application cache must not be accessed'); };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', {
      prisma: {
        user: { findUnique: async () => ({ preferences: { followUpCadenceDays: 7 } }) },
        application: {
          findMany: async (query: unknown) => { queries.push(query); return [{ ...row }]; },
          count: async () => 1,
          findFirst: async () => row,
          create: async () => row,
          update: async (args: { data: Record<string, unknown> }) => { writes.push(args.data); return row; },
          updateMany: async () => ({ count: 1 })
        }
      },
      ApplicationStatus: { APPLIED: 'APPLIED', INTERVIEW: 'INTERVIEW', OFFER: 'OFFER', REJECTED: 'REJECTED' },
      PriorityLevel: { MEDIUM: 'MEDIUM' }
    }],
    ['../../services/crypto.service.js', {
      cryptoService: {
        safeDecrypt: (value: unknown) => typeof value === 'string' ? value.replace(/^vault:/, '') : value,
        encrypt: (value: string) => `vault:${value}`
      }
    }],
    ['../../services/redis-cache.service.js', {
      redisCache: { get: forbiddenCacheCall, set: forbiddenCacheCall, invalidateUserApps: forbiddenCacheCall }
    }]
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
  const id = require.resolve('./applications.service.js');
  const previous = require.cache[id];
  Reflect.deleteProperty(require.cache, id);
  t.after(() => {
    if (previous) require.cache[id] = previous;
    else Reflect.deleteProperty(require.cache, id);
  });
  const { ApplicationsService } = require('./applications.service.js') as typeof import('./applications.service.js');
  const service = new ApplicationsService();
  assert.equal((await service.listApplications('account-a', {})).applications[0].companyName, 'Acme');
  row.companyName = 'vault:Updated company';
  assert.equal((await service.listApplications('account-a', {})).applications[0].companyName, 'Updated company');
  assert.equal((await service.listApplications('account-a', { search: 'typescript' })).totalCount, 1);
  await service.listApplications('account-b', { status: 'INTERVIEW' });
  assert.equal(queries.length, 4);
  assert.deepEqual((queries[3] as { where: unknown }).where, { userId: 'account-b', isArchived: false, status: 'INTERVIEW' });
  await service.createApplication('account-a', { companyName: 'Acme', roleTitle: 'Engineer' });
  await service.updateStatus('account-a', row.id, 'INTERVIEW');
  await service.updateApplication('account-a', row.id, { notes: 'Updated' });
  await service.archiveApplication('account-a', row.id);
  await service.batchArchiveApplications('account-a', [row.id]);
  await service.updateApplication('account-a', row.id, { status: 'INTERVIEW' });
  assert.deepEqual(writes.at(-1)?.timeline, { create: { eventType: 'STATUS_CHANGED', description: 'Moved stage from APPLIED to INTERVIEW', metadata: { previousStatus: 'APPLIED', newStatus: 'INTERVIEW', source: 'manual' } } });
  await service.updateApplication('account-a', row.id, { status: 'REJECTED' });
  assert.equal(writes.at(-1)?.nextFollowUpDate, null);
  await service.updateApplication('account-a', row.id, { notes: 'Only notes changed', status: 'APPLIED' });
  assert.equal(writes.at(-1)?.timeline, undefined);
  assert.equal(cacheCalls, 0);
});
