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
  const deadline = new Date('2026-12-10T16:30:00Z');
  const assessment = { ...row, status: 'OA_TEST', stageDueDate: deadline, assessmentSubmittedAt: null as Date | null,
    interviewCompletedAt: null as Date | null, interviewFollowUpAt: null as Date | null, timeline: [] };
  const assessmentEvents: unknown[] = [];
  const transaction = {
    $queryRaw: async (_query: TemplateStringsArray, id: string, owner: string) => id === row.id && owner === 'account-a' ? [{ id }] : [],
    application: {
      findUnique: async () => ({ ...assessment }),
      update: async ({ data }: { data: Partial<Pick<typeof assessment, 'assessmentSubmittedAt' | 'interviewCompletedAt' | 'interviewFollowUpAt'>> & { timeline: { create: unknown } } }) => {
        const { timeline, ...changes } = data;
        Object.assign(assessment, changes);
        assessmentEvents.push(timeline.create);
        return { ...assessment };
      }
    }
  };
  const forbiddenCacheCall = () => { cacheCalls++; throw new Error('Redis application cache must not be accessed'); };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', {
      prisma: {
        $transaction: async (operation: (client: typeof transaction) => Promise<unknown>) => operation(transaction),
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
      ApplicationStatus: { APPLIED: 'APPLIED', OA_TEST: 'OA_TEST', INTERVIEW: 'INTERVIEW', OFFER: 'OFFER', REJECTED: 'REJECTED' },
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
  assert.equal((await service.updateAssessmentSubmission('account-b', row.id, 'submit')).kind, 'missing');
  const submitted = await service.updateAssessmentSubmission('account-a', row.id, 'submit');
  assert.equal(submitted.kind, 'updated');
  assert.ok(assessment.assessmentSubmittedAt instanceof Date);
  assert.equal(assessment.status, 'OA_TEST');
  assert.equal(assessment.stageDueDate, deadline);
  const submittedAt = assessment.assessmentSubmittedAt;
  await service.updateAssessmentSubmission('account-a', row.id, 'submit');
  assert.equal(assessment.assessmentSubmittedAt, submittedAt);
  assert.equal(assessmentEvents.length, 1);
  await service.updateAssessmentSubmission('account-a', row.id, 'undo');
  assert.equal(assessment.assessmentSubmittedAt, null);
  assert.equal(assessment.stageDueDate, deadline);
  assert.deepEqual(assessmentEvents.map(event => (event as { eventType: string }).eventType), ['ASSESSMENT_SUBMITTED', 'ASSESSMENT_REOPENED']);
  assert.deepEqual((assessmentEvents[0] as { metadata: unknown }).metadata, { source: 'manual', originalDeadline: deadline.toISOString() });
  assessment.status = 'INTERVIEW';
  assert.equal((await service.updateAssessmentSubmission('account-a', row.id, 'submit')).kind, 'wrong-stage');
  assert.equal((await service.updateInterviewProgress('account-a', row.id, { action: 'follow-up', followUpAt: '2026-12-16T00:00:00Z' })).kind, 'not-completed');
  const followUpAt = '2026-12-16T00:00:00.000Z';
  const completed = await service.updateInterviewProgress('account-a', row.id, { action: 'complete', followUpAt });
  assert.equal(completed.kind, 'updated');
  assert.ok(assessment.interviewCompletedAt instanceof Date);
  assert.equal(assessment.interviewFollowUpAt?.toISOString(), followUpAt);
  assert.equal(assessment.status, 'INTERVIEW');
  assert.equal(assessment.stageDueDate, deadline);
  await service.updateInterviewProgress('account-a', row.id, { action: 'complete', followUpAt });
  assert.equal(assessmentEvents.length, 3);
  await service.updateInterviewProgress('account-a', row.id, { action: 'follow-up', followUpAt: null });
  assert.equal(assessment.interviewFollowUpAt, null);
  await service.updateInterviewProgress('account-a', row.id, { action: 'undo' });
  assert.equal(assessment.interviewCompletedAt, null);
  assert.equal(assessment.stageDueDate, deadline);
  assert.deepEqual(assessmentEvents.slice(2).map(event => (event as { eventType: string }).eventType), [
    'INTERVIEW_COMPLETED', 'INTERVIEW_FOLLOW_UP_UPDATED', 'INTERVIEW_REOPENED'
  ]);
  assert.equal(cacheCalls, 0);
});
