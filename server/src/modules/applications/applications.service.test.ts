import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';

test('application reads and edits use PostgreSQL without Redis caching or invalidation', async t => {
  const queries: unknown[] = [];
  const row = {
    id: 'application-a', companyName: 'vault:Acme', roleTitle: 'vault:Engineer',
    notes: 'vault:TypeScript', salaryRange: null, jobUrl: null, location: null,
    status: 'APPLIED', nextFollowUpDate: null as Date | null, version: 0, stageDueDate: null as Date | null,
    hasReply: false, lastInboundDate: null as Date | null, lastOutboundDate: null as Date | null,
    appliedDate: new Date(Date.now() - 5 * 86400000), followUpCount: 0
  };
  let cacheCalls = 0;
  const writes: Array<Record<string, unknown>> = [];
  const creations: Array<Record<string, unknown>> = [];
  const deadline = new Date('2026-12-10T16:30:00Z');
  const assessment = { ...row, status: 'OA_TEST', stageDueDate: deadline, assessmentSubmittedAt: null as Date | null,
    interviewCompletedAt: null as Date | null, interviewFollowUpAt: null as Date | null, timeline: [] };
  const assessmentEvents: unknown[] = [];
  let assessmentMode = false;
  const receipts = new Map<string, { applicationId: string }>();
  let failWrite = false;
  let archived = false;
  let queue = Promise.resolve();
  const currentRow = () => assessmentMode ? assessment : row;
  const transaction = {
    $queryRaw: async (_query: TemplateStringsArray, id: string, owner: string) => id === row.id && owner === 'account-a' && !archived ? [{ id }] : [],
    application: {
      findFirst: async () => ({ ...currentRow() }),
      update: async ({ data }: { data: Record<string, unknown> & { version: { increment: number }; timeline: { create: { id: string; eventType: string } | Array<{ id: string; eventType: string }> } } }) => {
        if (failWrite) throw new Error('Simulated transaction failure');
        const { timeline, version, ...changes } = data;
        const active = currentRow();
        Object.assign(active, changes);
        active.version += version.increment;
        for (const event of Array.isArray(timeline.create) ? timeline.create : [timeline.create]) {
          receipts.set(event.id, { applicationId: active.id });
          if (assessmentMode) assessmentEvents.push(event);
        }
        writes.push(data);
        return { ...active };
      }
    },
    timelineEvent: { findUnique: async ({ where }: { where: { id: string } }) => receipts.get(where.id) || null }
  };
  const forbiddenCacheCall = () => { cacheCalls++; throw new Error('Redis application cache must not be accessed'); };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', {
      prisma: {
        $transaction: (operation: (client: typeof transaction) => Promise<unknown>) => {
          const result = queue.then(() => operation(transaction));
          queue = result.then(() => undefined, () => undefined);
          return result;
        },
        user: { findUnique: async () => ({ preferences: { followUpCadenceDays: 7 } }) },
        application: {
          findMany: async (query: unknown) => { queries.push(query); return [{ ...row }]; },
          count: async () => 1,
          findFirst: async () => row,
          create: async ({ data }: { data: Record<string, unknown> }) => { creations.push(data); return { ...row, ...data }; },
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
  await t.test('historical manual creation uses the original date for age and the first reminder', async () => {
    const applied = new Date(Date.now() - 30 * 86400000);
    const created = await service.createApplication('account-a', { companyName: 'Acme', roleTitle: 'Engineer', appliedDate: applied.toISOString() });
    assert.equal(created.appliedDate.toISOString(), applied.toISOString());
    const record = creations.at(-1)!;
    assert.equal((record.nextFollowUpDate as Date).getTime(), applied.getTime() + 7 * 86400000);
    assert.equal((record.timeline as { create: { metadata: { appliedDate: string } } }).create.metadata.appliedDate, applied.toISOString());
    const count = creations.length;
    await assert.rejects(service.createApplication('account-a', { companyName: 'Acme', roleTitle: 'Engineer', appliedDate: new Date(Date.now() + 86400000) }), /future/);
    await assert.rejects(service.createApplication('account-a', { companyName: 'Acme', roleTitle: 'Engineer', appliedDate: '2026-02-30T00:00:00Z' }), /valid applied/);
    assert.equal(creations.length, count);
  });
  await t.test('date corrections adjust only untouched first reminders and atomically audit combined edits once', async () => {
    row.nextFollowUpDate = new Date(row.appliedDate.getTime() + 7 * 86400000);
    const originalDate = row.appliedDate.toISOString();
    const corrected = new Date(Date.now() - 35 * 86400000).toISOString();
    const version = row.version;
    await service.updateApplication('account-a', row.id, { appliedDate: corrected, expectedVersion: version });
    assert.equal(row.appliedDate.toISOString(), corrected);
    assert.equal((writes.at(-1)?.nextFollowUpDate as Date).getTime(), Date.parse(corrected) + 7 * 86400000);
    const event = (writes.at(-1)?.timeline as { create: { eventType: string; metadata: Record<string, unknown> } }).create;
    assert.equal(event.eventType, 'APPLIED_DATE_CHANGED');
    assert.equal(event.metadata.previousAppliedDate, originalDate); assert.equal(event.metadata.newAppliedDate, corrected);
    const afterFirst = receipts.size;
    await service.updateApplication('account-a', row.id, { appliedDate: corrected, expectedVersion: version });
    assert.equal(receipts.size, afterFirst);
    const custom = new Date(Date.now() + 18 * 86400000); row.nextFollowUpDate = custom;
    await service.updateApplication('account-a', row.id, { appliedDate: new Date(Date.now() - 36 * 86400000), expectedVersion: row.version });
    assert.equal(row.nextFollowUpDate, custom, 'a snoozed or explicitly scheduled reminder is preserved');
    row.lastOutboundDate = new Date(Date.now() - 86400000);
    row.nextFollowUpDate = new Date(row.appliedDate.getTime() + 7 * 86400000);
    const sentReminder = row.nextFollowUpDate;
    await service.updateApplication('account-a', row.id, { appliedDate: new Date(Date.now() - 37 * 86400000), expectedVersion: row.version });
    assert.equal(row.nextFollowUpDate, sentReminder, 'outbound-email history anchors its reminder');
    await assert.rejects(service.updateApplication('account-a', row.id, { appliedDate: new Date(Date.now() - 3600000), expectedVersion: row.version }), /recorded application emails/);
    const combinedDate = new Date(Date.now() - 38 * 86400000).toISOString();
    const combinedVersion = row.version;
    await service.updateApplication('account-a', row.id, { status: 'INTERVIEW', appliedDate: combinedDate, expectedVersion: combinedVersion });
    const both = (writes.at(-1)?.timeline as { create: Array<{ eventType: string }> }).create;
    assert.deepEqual(both.map(item => item.eventType), ['STATUS_CHANGED', 'APPLIED_DATE_CHANGED']);
    const afterBoth = receipts.size;
    await service.updateApplication('account-a', row.id, { status: 'INTERVIEW', appliedDate: combinedDate, expectedVersion: combinedVersion });
    assert.equal(receipts.size, afterBoth);
    row.status = 'APPLIED'; row.lastOutboundDate = null; row.nextFollowUpDate = null;
  });
  await service.updateStatus('account-a', row.id, 'INTERVIEW', row.version);
  const transition = writes.at(-1)?.timeline as { create: { eventType: string; metadata: unknown } };
  assert.equal(transition.create.eventType, 'STATUS_CHANGED');
  assert.deepEqual(transition.create.metadata, { previousStatus: 'APPLIED', newStatus: 'INTERVIEW', source: 'manual' });
  await service.updateApplication('account-a', row.id, { notes: 'Updated', expectedVersion: row.version });
  row.stageDueDate = new Date('2026-12-15T09:30:12.345Z');
  await service.updateApplication('account-a', row.id, { notes: 'Keep appointment time', expectedVersion: row.version });
  assert.equal(row.stageDueDate.toISOString(), '2026-12-15T09:30:12.345Z');
  const beforeInvalidDate = writes.length;
  await assert.rejects(service.updateApplication('account-a', row.id, { stageDueDate: '2026-02-30T09:30:00Z', expectedVersion: row.version }), /valid deadline/);
  await assert.rejects(service.createApplication('account-a', { companyName: 'Acme', roleTitle: 'Engineer', stageDueDate: '2026-02-30T09:30:00Z' }), /valid deadline/);
  assert.equal(writes.length, beforeInvalidDate);
  await service.updateApplication('account-a', row.id, { status: 'REJECTED', expectedVersion: row.version });
  assert.equal(writes.at(-1)?.nextFollowUpDate, null);
  await service.updateApplication('account-a', row.id, { notes: 'Only notes changed', expectedVersion: row.version });
  assert.equal((writes.at(-1)?.timeline as { create: { eventType: string } }).create.eventType, 'APPLICATION_UPDATED');
  row.nextFollowUpDate = new Date(); row.stageDueDate = new Date();
  await service.updateStatus('account-a', row.id, 'GHOSTED', row.version);
  assert.equal(row.nextFollowUpDate, null); assert.equal(row.stageDueDate, null);
  row.hasReply = true; row.lastInboundDate = new Date(Date.now() - 86400000);
  const reopenedAt = new Date(Date.now() + 7 * 86400000).toISOString();
  await service.updateApplication('account-a', row.id, { status: 'APPLIED', nextFollowUpDate: reopenedAt, expectedVersion: row.version });
  assert.equal((writes.at(-1)?.nextFollowUpDate as Date).toISOString(), reopenedAt);
  assert.equal(row.hasReply, true, 'reopening retains historical replies');
  await assert.rejects(service.updateApplication('account-a', row.id, { nextFollowUpDate: reopenedAt, expectedVersion: row.version }), /when reopening/);
  await service.updateStatus('account-a', row.id, 'GHOSTED', row.version);
  await assert.rejects(service.updateApplication('account-a', row.id, { status: 'APPLIED', nextFollowUpDate: '2020-01-01T00:00:00Z', expectedVersion: row.version }), /future follow-up/);
  await service.updateStatus('account-a', row.id, 'APPLIED', row.version);
  assert.equal(row.nextFollowUpDate, null, 'reopening without an explicit date leaves recruiter reminders off');
  const baseVersion = row.version;
  const beforeRetry = writes.length;
  await Promise.all([
    service.updateApplication('account-a', row.id, { notes: 'Retried request', expectedVersion: baseVersion }),
    service.updateApplication('account-a', row.id, { notes: 'Retried request', expectedVersion: baseVersion })
  ]);
  assert.equal(writes.length, beforeRetry + 1, 'concurrent duplicate requests write once');
  await assert.rejects(service.updateApplication('account-a', row.id, { notes: 'Stale edit', expectedVersion: baseVersion }), { name: 'ApplicationConflictError' });
  await assert.rejects(service.updateApplication('account-a', row.id, { notes: 'Old cache has no version' }), { name: 'ApplicationConflictError' });
  row.status = 'OFFER'; row.version++;
  await assert.rejects(service.updateStatus('account-a', row.id, 'INTERVIEW', baseVersion + 1), { name: 'ApplicationConflictError' });
  assert.equal(row.status, 'OFFER', 'newer Gmail stage remains intact');
  const retry = await service.updateApplication('account-a', row.id, { notes: 'Retried request', expectedVersion: baseVersion });
  assert.equal(retry?.status, 'OFFER', 'retry returns the latest state without reapplying');
  const eventsBeforeFailure = receipts.size;
  const versionBeforeFailure = row.version;
  failWrite = true;
  await assert.rejects(service.updateStatus('account-a', row.id, 'INTERVIEW', row.version), /Simulated transaction failure/);
  failWrite = false;
  assert.equal(receipts.size, eventsBeforeFailure);
  assert.equal(row.version, versionBeforeFailure);
  const competing = await Promise.allSettled([
    service.updateApplication('account-a', row.id, { notes: 'First edit', expectedVersion: row.version }),
    service.updateApplication('account-a', row.id, { notes: 'Other edit', expectedVersion: row.version })
  ]);
  assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(competing.filter(result => result.status === 'rejected').length, 1);
  assert.equal(await service.updateStatus('account-b', row.id, 'REJECTED', row.version), null);
  assert.equal(await service.updateStatus('account-a', 'missing', 'REJECTED', row.version), null);
  archived = true;
  assert.equal(await service.updateStatus('account-a', row.id, 'REJECTED', row.version), null);
  archived = false;
  assessmentMode = true;
  const assessmentAction = (action: 'submit' | 'undo') => service.updateAssessmentSubmission('account-a', row.id, action, assessment.version);
  const interviewAction = (progress: import('./applications.types.js').InterviewProgress) => service.updateInterviewProgress('account-a', row.id, progress, assessment.version);
  assert.equal((await service.updateAssessmentSubmission('account-b', row.id, 'submit')).kind, 'missing');
  const submitted = await assessmentAction('submit');
  assert.equal(submitted.kind, 'updated');
  assert.ok(assessment.assessmentSubmittedAt instanceof Date);
  assert.equal(assessment.status, 'OA_TEST');
  assert.equal(assessment.stageDueDate, deadline);
  assert.equal((assessment as typeof assessment & { nextFollowUpDate: Date | null }).nextFollowUpDate, null);
  const submittedAt = assessment.assessmentSubmittedAt;
  await assessmentAction('submit');
  assert.equal(assessment.assessmentSubmittedAt, submittedAt);
  assert.equal(assessmentEvents.length, 1);
  await assessmentAction('undo');
  assert.equal(assessment.assessmentSubmittedAt, null);
  assert.equal(assessment.stageDueDate, deadline);
  assert.deepEqual(assessmentEvents.map(event => (event as { eventType: string }).eventType), ['ASSESSMENT_SUBMITTED', 'ASSESSMENT_REOPENED']);
  assert.deepEqual((assessmentEvents[0] as { metadata: unknown }).metadata, { source: 'manual', originalDeadline: deadline.toISOString() });
  assessment.status = 'INTERVIEW';
  await assert.rejects(assessmentAction('submit'), /stage changed/);
  await assert.rejects(interviewAction({ action: 'follow-up', followUpAt: '2026-12-16T00:00:00Z' }), /before scheduling/);
  const followUpAt = '2026-12-16T00:00:00.000Z';
  const completed = await interviewAction({ action: 'complete', followUpAt });
  assert.equal(completed.kind, 'updated');
  assert.ok(assessment.interviewCompletedAt instanceof Date);
  assert.equal(assessment.interviewFollowUpAt?.toISOString(), followUpAt);
  assert.equal(assessment.status, 'INTERVIEW');
  assert.equal(assessment.stageDueDate, deadline);
  await interviewAction({ action: 'complete', followUpAt });
  assert.equal(assessmentEvents.length, 3);
  await interviewAction({ action: 'follow-up', followUpAt: null });
  assert.equal(assessment.interviewFollowUpAt, null);
  await interviewAction({ action: 'undo' });
  assert.equal(assessment.interviewCompletedAt, null);
  assert.equal(assessment.stageDueDate, deadline);
  assert.deepEqual(assessmentEvents.slice(2).map(event => (event as { eventType: string }).eventType), [
    'INTERVIEW_COMPLETED', 'INTERVIEW_FOLLOW_UP_UPDATED', 'INTERVIEW_REOPENED'
  ]);
  assert.equal(cacheCalls, 0);
  await service.archiveApplication('account-a', row.id);
  await service.batchArchiveApplications('account-a', [row.id]);
});
