import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import type { SavedJob } from '@applytrack/database';

test('wishlist writes encrypt data, scope ownership, detect duplicates and atomically apply or link once', async t => {
  const jobs = new Map<string, SavedJob>();
  interface ApplicationRow { id: string; userId: string; companyName: string; roleTitle: string; jobUrl: string | null; gmailThreadId: string | null; isArchived: boolean; appliedDate: Date; notes?: string | null; nextFollowUpDate?: Date; stageDueDate?: Date }
  const applications = new Map<string, ApplicationRow>();
  const encode = (value: string) => `encrypted:${value}`;
  const decode = (value: string) => { assert.ok(value.startsWith('encrypted:')); return value.slice(10); };
  let nextJob = 0; let nextApplication = 0; let failLink = false;
  let gate = Promise.resolve();
  interface Where { id?: string | { not: string }; userId?: string; isArchived?: boolean; appliedAt?: null; urlFingerprint?: string | null }
  const matches = (row: SavedJob, where: Where) => (!where.userId || row.userId === where.userId) && (where.isArchived === undefined || row.isArchived === where.isArchived)
    && (where.appliedAt === undefined || row.appliedAt === null) && (where.urlFingerprint === undefined || row.urlFingerprint === where.urlFingerprint)
    && (!where.id || (typeof where.id === 'string' ? row.id === where.id : row.id !== where.id.not));
  const client = {
    user: { findUnique: async () => ({ preferences: { followUpCadenceDays: 7 } }) },
    $queryRaw: async (parts: TemplateStringsArray, userId: string) => { assert.match(parts.join('?'), /FOR UPDATE/); return userId === 'deleted' ? [] : [{ id: userId }]; },
    savedJob: {
      findUnique: async ({ where }: { where: { userId_createRequestId: { userId: string; createRequestId: string } } }) => [...jobs.values()].find(row => row.userId === where.userId_createRequestId.userId && row.createRequestId === where.userId_createRequestId.createRequestId) || null,
      findFirst: async ({ where }: { where: Where }) => [...jobs.values()].find(row => matches(row, where)) || null,
      findMany: async ({ where }: { where: Where }) => [...jobs.values()].filter(row => matches(row, where)),
      create: async ({ data }: { data: Omit<SavedJob, 'id' | 'createdAt' | 'updatedAt' | 'isArchived' | 'appliedAt' | 'applicationId'> }) => {
        const row: SavedJob = { ...data, id: `saved-${++nextJob}`, isArchived: false, appliedAt: null, applicationId: null, createdAt: new Date(), updatedAt: new Date() }; jobs.set(row.id, row); return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<SavedJob> }) => {
        if (failLink && data.applicationId) throw new Error('fixture rollback');
        const row = jobs.get(where.id); assert.ok(row); const updated = { ...row, ...data }; jobs.set(row.id, updated); return updated;
      },
      updateMany: async ({ where, data }: { where: Where; data: Partial<SavedJob> }) => {
        const rows = [...jobs.values()].filter(row => matches(row, where)); for (const row of rows) jobs.set(row.id, { ...row, ...data }); return { count: rows.length };
      }
    },
    application: {
      findMany: async ({ where }: { where: { userId: string; isArchived: boolean } }) => [...applications.values()].filter(row => row.userId === where.userId && row.isArchived === where.isArchived),
      findFirst: async ({ where }: { where: { id: string; userId: string; isArchived: boolean } }) => [...applications.values()].find(row => row.id === where.id && row.userId === where.userId && row.isArchived === where.isArchived) || null,
      create: async ({ data }: { data: Omit<ApplicationRow, 'id' | 'gmailThreadId' | 'isArchived'> }) => { const row: ApplicationRow = { ...data, id: `application-${++nextApplication}`, gmailThreadId: null, isArchived: false }; applications.set(row.id, row); return { id: row.id }; }
    }
  };
  const database = { ...client, $transaction: async <Value>(operation: (transaction: typeof client) => Promise<Value>): Promise<Value> => {
    const previous = gate; let release = () => {}; gate = new Promise<void>(resolve => { release = resolve; }); await previous;
    const savedBefore = structuredClone(jobs); const appsBefore = structuredClone(applications);
    try { return await operation(client); } catch (error) { jobs.clear(); applications.clear(); for (const [id, row] of savedBefore) jobs.set(id, row); for (const [id, row] of appsBefore) applications.set(id, row); throw error; }
    finally { release(); }
  } };
  for (const [specifier, exports] of [
    ['@applytrack/database', { prisma: database }],
    ['../../config/env.js', { env: { TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('hex') } }],
    ['../../services/crypto.service.js', { cryptoService: { encrypt: encode, decrypt: decode, safeDecrypt: (value: string | null) => value?.startsWith('encrypted:') ? decode(value) : value } }]
  ] as Array<[string, unknown]>) {
    const id = require.resolve(specifier); const previous = require.cache[id]; const replacement = new Module(id); replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const moduleId = require.resolve('./saved-jobs.service.js'); const previous = require.cache[moduleId]; Reflect.deleteProperty(require.cache, moduleId);
  t.after(() => { if (previous) require.cache[moduleId] = previous; else Reflect.deleteProperty(require.cache, moduleId); });
  const { savedJobsService: service } = require('./saved-jobs.service.js') as typeof import('./saved-jobs.service.js');
  const input = { companyName: 'Example', roleTitle: 'Engineer', jobUrl: 'https://www.example.test/jobs/1?utm_source=mail', notes: 'Private notes', jobDescription: 'Private description', deadline: '2026-12-20', createRequestId: 'request-a' };
  const first = await service.create('owner', input);
  const raw = jobs.get(first.id)!;
  for (const key of ['companyName', 'roleTitle', 'jobUrl', 'notes', 'jobDescription'] as const) assert.ok(raw[key]?.startsWith('encrypted:'));
  for (const key of ['userId', 'urlFingerprint', 'createRequestId', 'isArchived']) assert.equal(key in first, false);
  assert.equal((await service.create('owner', input)).id, first.id); assert.equal(jobs.size, 1);
  await assert.rejects(service.create('owner', { ...input, createRequestId: 'different', jobUrl: 'https://example.test/jobs/1' }), error => error instanceof Error && 'matches' in error && Array.isArray(error.matches) && error.matches.length > 0);
  await assert.rejects(service.get('other', first.id), /not found/);
  await assert.rejects(service.update('other', first.id, { companyName: 'Cross-account edit' }), /unavailable/);
  await assert.rejects(service.archive('other', first.id), /not found/);
  const other = await service.create('other', { ...input, createRequestId: 'request-other' }); assert.notEqual(other.id, first.id);
  const [a, b] = await Promise.all([service.apply('owner', first.id, '2026-11-12'), service.apply('owner', first.id, '2026-11-12')]);
  assert.equal(a.applicationId, b.applicationId); assert.equal(applications.size, 1); assert.equal(b.alreadyApplied, true);
  const applied = applications.get(a.applicationId)!;
  assert.equal(applied.appliedDate.toISOString().slice(0, 10), '2026-11-12');
  assert.equal(applied.nextFollowUpDate?.toISOString().slice(0, 10), '2026-11-19');
  assert.equal(applied.stageDueDate, undefined); assert.ok(decode(applied.notes!).includes('Private description'));
  await assert.rejects(service.apply('other', other.id, '', false, a.applicationId), /not found/);
  const rollback = await service.create('owner', { companyName: 'Rollback', roleTitle: 'Engineer', createRequestId: 'rollback' });
  failLink = true; await assert.rejects(service.apply('owner', rollback.id, '2026-11-15'), /fixture rollback/); failLink = false;
  assert.equal(applications.size, 1); assert.equal(jobs.get(rollback.id)?.appliedAt, null);
  const suggestion = await service.create('owner', { companyName: 'Gmail Company', roleTitle: 'Developer', createRequestId: 'suggestion' });
  applications.set('gmail-application', { id: 'gmail-application', userId: 'owner', companyName: encode('Gmail Company'), roleTitle: encode('Developer'), jobUrl: null, gmailThreadId: 'thread', isArchived: false, appliedDate: new Date('2026-11-10') });
  const list = await service.list('owner'); const matching = list.find(row => row.id === suggestion.id)!;
  assert.equal(matching.matches[0].fromGmail, true); assert.equal('jobDescription' in matching, false); assert.equal('notes' in matching, false);
  const beforeDuplicate = applications.size;
  await assert.rejects(service.apply('owner', suggestion.id, '2026-11-11'), error => error instanceof Error && 'matches' in error && Array.isArray(error.matches) && error.matches.some((match: { id: string }) => match.id === 'gmail-application'));
  assert.equal(applications.size, beforeDuplicate); assert.equal(jobs.get(suggestion.id)?.applicationId, null);
  await service.apply('owner', suggestion.id, '', false, 'gmail-application'); assert.equal(jobs.get(suggestion.id)?.applicationId, 'gmail-application');
  const count = applications.size; await service.archive('owner', suggestion.id); assert.equal(jobs.get(suggestion.id)?.isArchived, true); assert.equal(applications.size, count);
  assert.ok((await service.export('owner')).every(row => row.id !== other.id));
  const normalized = await service.create('owner', { companyName: 'Acme Pvt Ltd', roleTitle: 'Software Engineer', createRequestId: 'normalized-link' });
  applications.set('cold-mail', { id: 'cold-mail', userId: 'owner', companyName: encode('Acme'), roleTitle: encode('Application for SDE at Acme'),
    jobUrl: null, gmailThreadId: 'cold-thread', isArchived: false, appliedDate: new Date('2025-10-01'), notes: encode('Existing recruiter notes') });
  applications.set('other-owner-mail', { ...applications.get('cold-mail')!, id: 'other-owner-mail', userId: 'other' });
  applications.set('archived-mail', { ...applications.get('cold-mail')!, id: 'archived-mail', isArchived: true });
  applications.set('different-role', { ...applications.get('cold-mail')!, id: 'different-role', roleTitle: encode('Product Designer') });
  const normalizedMatch = (await service.list('owner')).find(row => row.id === normalized.id)!;
  assert.deepEqual(normalizedMatch.matches.map(match => match.id), ['cold-mail']);
  assert.equal(normalizedMatch.matches[0].appliedDate?.toISOString(), '2025-10-01T00:00:00.000Z');
  assert.equal(jobs.get(normalized.id)?.appliedAt, null, 'checking suggestions never marks a saved job applied');
  const beforeOldMatch = applications.size;
  await assert.rejects(service.apply('owner', normalized.id, '2026-12-01'), error => error instanceof Error && 'matches' in error
    && Array.isArray(error.matches) && error.matches.some((match: { id: string }) => match.id === 'cold-mail'));
  assert.equal(applications.size, beforeOldMatch, 'an older matching cold email still requires a link-or-separate decision');
  await assert.rejects(service.apply('owner', normalized.id, '', false, 'archived-mail'), /not found/);
  await assert.rejects(service.apply('owner', normalized.id, '', false, 'other-owner-mail'), /not found/);
  const existingColdMail = structuredClone(applications.get('cold-mail'));
  await service.apply('owner', normalized.id, '', false, 'cold-mail');
  assert.equal(jobs.get(normalized.id)?.appliedAt?.toISOString(), '2025-10-01T00:00:00.000Z');
  assert.deepEqual(applications.get('cold-mail'), existingColdMail, 'linking preserves the Gmail record, dates and notes');
  assert.equal((await service.apply('owner', normalized.id, '', false, 'cold-mail')).alreadyApplied, true);
  assert.equal(applications.size, beforeOldMatch);
  await assert.rejects(service.apply('owner', normalized.id, '', false, 'different-role'), /already linked/);
  const separate = await service.create('owner', { companyName: 'Acme', roleTitle: 'SWE', createRequestId: 'separate-confirmed' });
  const separatelyApplied = await service.apply('owner', separate.id, '2026-12-01', true);
  assert.notEqual(separatelyApplied.applicationId, 'cold-mail');
  assert.equal(applications.size, beforeOldMatch + 1, 'a user can still explicitly create a separate application');
  applications.get('cold-mail')!.isArchived = true;
  const unavailable = (await service.list('owner')).find(row => row.id === normalized.id)!;
  assert.equal(unavailable.applicationUnavailable, true);
  assert.ok(unavailable.matches.some(match => match.id === separatelyApplied.applicationId));
  await assert.rejects(service.apply('owner', normalized.id, '2026-12-02'), /relink/);
  await assert.rejects(service.apply('owner', normalized.id, '', false, 'other-owner-mail'), /not found/);
  await service.apply('owner', normalized.id, '', false, separatelyApplied.applicationId);
  assert.equal((await service.list('owner')).find(row => row.id === normalized.id)?.applicationUnavailable, false);
  assert.equal(jobs.get(normalized.id)?.appliedAt?.toISOString().slice(0, 10), '2026-12-01');
  assert.equal(applications.size, beforeOldMatch + 1);
  await assert.rejects(service.create('deleted', { ...input, createRequestId: 'blocked' }), /unavailable/);
});
