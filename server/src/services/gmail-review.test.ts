import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import { classifyGmailFailure, gmailFailure } from './gmail-diagnostics.js';
import { pruneGmailReview, retrievalState, queueLegacyGmailReviews, GMAIL_REVIEW_RETENTION_MS, type GmailRetrievalState } from './gmail-retrieval-state.js';
import type { ExtractedEmailMetadata } from './gmail.service.js';
import { gmailThreadStore } from '../test-utils/gmail-thread-store.js';

test('diagnostics separate access, quotas, database and parsing without exposing raw error content', () => {
  assert.equal(classifyGmailFailure({ code: 'P2024', message: 'private database URI' }, 'processing'), 'database');
  assert.equal(classifyGmailFailure({ code: 403, message: 'User rate limit exceeded private email' }, 'gmail'), 'rate_limit');
  assert.equal(classifyGmailFailure({ code: 403 }, 'gmail'), 'access');
  assert.equal(classifyGmailFailure(new Error('Gmail message has no valid received date.'), 'gmail'), 'parsing');
  assert.equal(classifyGmailFailure(new Error('private token'), 'gmail'), 'gmail_unavailable');
  assert.equal(gmailFailure('database', 82).message.includes('private'), false);
});

test('review expiry removes old IDs and resolutions, retains fresh retries, and seeds legacy first-seen dates', () => {
  const now = Date.now();
  const state: GmailRetrievalState = { cursor: '100', cutoff: new Date(now).toISOString(), snapshotPages: 5, snapshotComplete: true,
    unmatchedIds: ['expired', 'fresh', 'legacy', 'ignored'], unmatchedSeenAt: { expired: new Date(now - GMAIL_REVIEW_RETENTION_MS).toISOString(), fresh: new Date(now - 1000).toISOString() },
    unmatchedRetryIds: ['expired', 'fresh', 'ignored'], pending: { kind: 'history', ids: ['expired', 'fresh', 'ignored', 'unrelated'] },
    reviewResolutions: [{ id: 'ignored', action: 'ignore', at: new Date(now).toISOString() }, { id: 'old-ignore', action: 'ignore', at: new Date(now - GMAIL_REVIEW_RETENTION_MS).toISOString() }] };
  const cleaned = pruneGmailReview(state, now);
  assert.deepEqual(cleaned.unmatchedIds, ['fresh', 'legacy']);
  assert.deepEqual(cleaned.pending?.ids, ['fresh', 'unrelated']);
  assert.deepEqual(cleaned.unmatchedRetryIds, ['fresh']);
  assert.deepEqual(Object.keys(cleaned.unmatchedSeenAt || {}), ['fresh', 'legacy']);
  assert.equal(cleaned.reviewResolutions?.length, 1);
  assert.equal(cleaned.unmatchedSeenAt?.legacy, new Date(now).toISOString());
});

test('legacy recovery queues only unchecked reviews of owned Applied cards and remains bounded and idempotent', () => {
  const at = new Date().toISOString();
  const state: GmailRetrievalState = { cursor: '100', cutoff: at, snapshotPages: 5, snapshotComplete: true, reviewResolutions: [
    { id: 'recover', action: 'create', applicationId: 'applied', at }, { id: 'ignored', action: 'ignore', applicationId: 'applied', at },
    { id: 'archived', action: 'create', applicationId: 'archived-app', at }, { id: 'corrected', action: 'link', applicationId: 'rejected', at },
    { id: 'new-review', action: 'create', applicationId: 'applied', statusRecoveryChecked: true, at }, { id: 'foreign', action: 'create', applicationId: 'foreign-app', at }
  ] };
  const apps = [{ id: 'applied', status: 'APPLIED', isArchived: false }, { id: 'rejected', status: 'REJECTED', isArchived: false }, { id: 'archived-app', status: 'APPLIED', isArchived: true }] as const;
  const queued = queueLegacyGmailReviews(state, apps);
  assert.deepEqual(queued.unmatchedIds, ['recover']); assert.deepEqual(queued.unmatchedRetryIds, ['recover']);
  assert.equal(queued.reviewResolutions?.find(item => item.id === 'recover')?.needsStatusReview, true);
  const retried = queueLegacyGmailReviews({ ...queued, unmatchedRetryIds: [] }, apps);
  assert.deepEqual(retried.unmatchedIds, ['recover']); assert.deepEqual(retried.unmatchedRetryIds, []);
  const full = queueLegacyGmailReviews({ ...state, unmatchedIds: Array.from({ length: 500 }, (_, index) => `pending-${index}`) }, apps);
  assert.equal(full.unmatchedIds?.length, 500); assert.equal(full.reviewResolutions?.find(item => item.id === 'recover')?.statusRecoveryChecked, undefined);
});

test('review is owner-scoped, atomic and idempotent; creates encrypt fields, links respect chronology, and ignore never calls Gmail', async t => {
  const encode = (value: string) => `vault:${value}`;
  const owner = 'review-owner';
  const user = { id: owner, email: 'owner@example.test', encryptedGoogleToken: 'fixture', preferences: { gmailReadAccessVersion: 1, targetRole: 'Engineer', gmailRetrieval: {} as GmailRetrievalState } };
  const now = new Date(); const mailDate = new Date(now.getTime() - 2 * 86_400_000); const appliedDate = new Date(now.getTime() - 10 * 86_400_000).toISOString().slice(0, 10);
  user.preferences.gmailRetrieval = { cursor: '100', cutoff: new Date(now.getTime() - 45 * 86_400_000).toISOString(), classificationVersion: 3, snapshotComplete: true, snapshotPages: 5, unmatchedIds: ['ignore', 'create', 'link', 'foreign', 'archived', 'busy', 'rollback'] };
  interface Row { id: string; userId: string; companyName: string; roleTitle: string; companyDomain: string | null; gmailThreadId: string | null; status: string; appliedDate: Date; updatedAt: Date; isArchived: boolean; lastInboundDate: Date | null; lastOutboundDate: Date | null; hasReply: boolean; nextFollowUpDate: Date | null; version: number }
  interface Event { id: string; applicationId: string; eventType: string; createdAt: Date; description: string; metadata?: unknown }
  interface Where { id?: string; userId?: string; gmailThreadId?: string; isArchived?: boolean }
  const rows = new Map<string, Row>(); const events = new Map<string, Event>();
  const threads = gmailThreadStore();
  const makeRow = (id: string, userId = owner, company = 'Agoda'): Row => ({ id, userId, companyName: encode(company), roleTitle: encode('Software Engineer Intern'), companyDomain: 'agoda.test', gmailThreadId: null, status: 'APPLIED', appliedDate: new Date(appliedDate), updatedAt: now, isArchived: false, lastInboundDate: null, lastOutboundDate: null, hasReply: false, nextFollowUpDate: now, version: 0 });
  const linkId = '10000000-0000-4000-8000-000000000001', foreignId = '10000000-0000-4000-8000-000000000002';
  rows.set(linkId, makeRow(linkId, owner, 'OtherCo')); rows.set(foreignId, makeRow(foreignId, 'other'));
  const archived = makeRow('archived-row', owner, 'DismissedCo'); archived.isArchived = true; rows.set(archived.id, archived);
  let lease: Date | null = null, creations = 0, fetches = 0, failUpdate = false;
  const matches = (row: Row, where: Where) => Object.entries(where).every(([key, value]) => row[key as keyof Row] === value);
  const application = {
    findFirst: async ({ where }: { where: Where }) => [...rows.values()].find(row => matches(row, where)) || null,
    findMany: async ({ where }: { where: Where }) => [...rows.values()].filter(row => matches(row, where)).map(row => ({ ...row, emailThreads: [...threads.links.values()].filter(link => link.applicationId === row.id).map(link => ({ threadId: link.threadId })) })),
    create: async ({ data }: { data: Partial<Row> & { timeline: { create: Omit<Event, 'createdAt' | 'applicationId'> & { createdAt?: Date } } } }) => {
      creations++; const row = Object.assign(makeRow(`created-${creations}`), data); rows.set(row.id, row);
      events.set(data.timeline.create.id, { ...data.timeline.create, applicationId: row.id, createdAt: data.timeline.create.createdAt || now }); return row;
    },
    update: async ({ where, data }: { where: { id: string }; data: Partial<Omit<Row, 'version'>> & { version?: number | { increment: number } } }) => {
      if (failUpdate) throw Object.assign(new Error('private db connection string'), { code: 'P2024' });
      const row = rows.get(where.id); assert.ok(row);
      const { version, ...changes } = data;
      Object.assign(row, changes);
      if (version !== undefined) row.version = typeof version === 'number' ? version : row.version + version.increment;
      return row;
    }
  };
  const transaction = {
    applicationEmailThread: threads.applicationEmailThread,
    application, user: { findUnique: async () => user },
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      if (parts.join('').includes('FROM "User"')) return [{ id: owner, gmailSyncLeaseUntil: lease }];
      const row = rows.get(String(values[0])); return row && row.userId === values[1] && !row.isArchived ? [{ id: row.id }] : [];
    },
    $executeRaw: async (_parts: TemplateStringsArray, ...values: unknown[]) => { user.preferences.gmailRetrieval = JSON.parse(String(values[0])); return 1; },
    timelineEvent: {
      findUnique: async ({ where }: { where: { id: string } }) => events.get(where.id) || null,
      findFirst: async ({ where }: { where: { applicationId: string } }) => [...events.values()].filter(event => event.applicationId === where.applicationId && ['STATUS_CHANGED', 'STAGE_CONFIRMED'].includes(event.eventType)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] || null,
      create: async ({ data }: { data: Event }) => { events.set(data.id, data); return data; }
    }
  };
  let serial = Promise.resolve();
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: { application, applicationEmailThread: threads.applicationEmailThread, $executeRaw: transaction.$executeRaw, user: { findFirst: async ({ where }: { where: { id: string } }) => where.id === owner ? user : null, findUnique: async () => user },
      $transaction: (fn: (client: typeof transaction) => Promise<unknown>) => {
        const result = serial.then(async () => {
          const rowSnapshot = structuredClone(rows), eventSnapshot = structuredClone(events), threadSnapshot = structuredClone(threads.links), preferences = structuredClone(user.preferences), previousCreations = creations;
          try { return await fn(transaction); } catch (error) { rows.clear(); for (const [id, row] of rowSnapshot) rows.set(id, row); events.clear(); for (const [id, event] of eventSnapshot) events.set(id, event); threads.links.clear(); for (const [id, link] of threadSnapshot) threads.links.set(id, link); user.preferences = preferences; creations = previousCreations; throw error; }
        }); serial = result.then(() => {}, () => {}); return result;
      } }, ApplicationStatus: { APPLIED: 'APPLIED', OA_TEST: 'OA_TEST', INTERVIEW: 'INTERVIEW', OFFER: 'OFFER', REJECTED: 'REJECTED', GHOSTED: 'GHOSTED' } }],
    ['../config/env.js', { env: {} }],
    ['googleapis', { google: { auth: { OAuth2: class { setCredentials() {} } }, gmail: () => ({ users: { history: { list: async () => ({ data: { history: [], historyId: '200' } }) } } }) } }],
    ['./crypto.service.js', { cryptoService: { decrypt: () => 'fixture', encrypt: encode, safeDecrypt: (value: string) => value?.replace(/^vault:/, '') } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier), previous = require.cache[id], replacement = new Module(id); replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  for (const specifier of ['./gmail.service.js', './gmail-review.service.js']) {
    const id = require.resolve(specifier), previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const { gmailService } = require('./gmail.service.js') as typeof import('./gmail.service.js');
  const { gmailReviewService, gmailReviewActionSchema } = require('./gmail-review.service.js') as typeof import('./gmail-review.service.js');
  const meta = (id: string): ExtractedEmailMetadata => ({ messageId: id, threadId: `thread-${id}`, from: 'careers@agoda.test', to: 'me@example.test',
    subject: id === 'contest' ? 'LeetCode Weekly Contest coding challenge' : id === 'promo' ? 'Free interview preparation masterclass' : id === 'preview-only' || id === 'legacy-unclear' ? 'Regarding your Application to PreviewCo' : `${id === 'archived' ? 'DismissedCo' : id === 'link' ? 'OtherCo' : 'Agoda'} Software Engineer Intern application outcome`,
    snippet: id === 'contest' || id === 'promo' ? 'Join our event and improve your skills.' : id === 'preview-only' || id === 'legacy-unclear' ? 'Thank you for your interest. Read the original email for the outcome.' : 'We will not be moving forward with your application.', date: mailDate, companyName: 'Agoda', labels: [], automated: true, bulk: false, isLikelyJobApplication: false });
  const overrides = new Map<string, ExtractedEmailMetadata>();
  t.mock.method(gmailService, 'fetchReviewMetadata', async (_user: string, ids: string[]) => { fetches++; return ids.map(id => ({ id, meta: overrides.get(id) || meta(id), error: null })); });
  assert.equal(gmailReviewActionSchema.safeParse({ action: 'ignore', userId: 'other' }).success, false);
  assert.equal(gmailReviewActionSchema.safeParse({ action: 'create', companyName: 'Agoda', roleTitle: 'Intern', appliedDate: '2026-02-31' }).success, false);
  await assert.rejects(gmailReviewService.resolve('other', 'create', { action: 'ignore' }), /unavailable/);
  await assert.rejects(gmailReviewService.resolve(owner, 'not-pending', { action: 'ignore' }), /no longer pending/);
  assert.equal(fetches, 0);
  await gmailReviewService.resolve(owner, 'ignore', { action: 'ignore' });
  await gmailReviewService.resolve(owner, 'ignore', { action: 'ignore' });
  assert.equal(fetches, 0); assert.equal(user.preferences.gmailRetrieval.reviewResolutions?.length, 1);
  const input = { action: 'create', companyName: 'Agoda', roleTitle: 'Software Engineer Intern', appliedDate };
  await Promise.all([gmailReviewService.resolve(owner, 'create', input), gmailReviewService.resolve(owner, 'create', input)]);
  assert.equal(creations, 1); assert.equal(rows.get('created-1')?.status, 'REJECTED');
  assert.equal(rows.get('created-1')?.companyName, encode('Agoda'));
  assert.equal(events.size, 2); assert.equal(JSON.stringify(user.preferences).includes('application outcome'), false);
  events.set('manual', { id: 'manual', applicationId: linkId, eventType: 'STATUS_CHANGED', createdAt: now, description: 'manual' });
  const linked = await gmailReviewService.resolve(owner, 'link', { action: 'link', applicationId: linkId });
  assert.equal(linked.stageApplied, false); assert.equal(rows.get(linkId)?.status, 'APPLIED');
  await assert.rejects(gmailReviewService.resolve(owner, 'foreign', { action: 'link', applicationId: foreignId }), /your account/);
  await assert.rejects(gmailReviewService.resolve(owner, 'archived', { action: 'create', companyName: 'DismissedCo', roleTitle: 'Software Engineer Intern', appliedDate }), /dismissed/);
  lease = new Date(now.getTime() + 60_000);
  await assert.rejects(gmailReviewService.resolve(owner, 'busy', { action: 'ignore' }), /sync is running/); lease = null;
  failUpdate = true;
  const beforeFailedThreads = threads.links.size;
  await assert.rejects(gmailReviewService.resolve(owner, 'rollback', { action: 'create', companyName: 'RollbackCo', roleTitle: 'Software Engineer Intern', appliedDate }), /private db/);
  assert.equal(creations, 1); assert.ok(user.preferences.gmailRetrieval.unmatchedIds?.includes('rollback'));
  assert.equal(threads.links.size, beforeFailedThreads, 'failed email processing rolls back its thread claim');
  assert.equal(user.preferences.targetRole, 'Engineer');
  const list = await gmailReviewService.list(owner, 0);
  assert.ok(list.items.every(item => user.preferences.gmailRetrieval.unmatchedIds?.includes(item.id)));
  assert.ok(list.items.some(item => item.subject.includes('application outcome')));
  assert.equal(JSON.stringify(user.preferences).includes('application outcome'), false);
  assert.ok(retrievalState(user.preferences));
  failUpdate = false;
  user.preferences.gmailRetrieval.unmatchedIds!.push('contest', 'promo', 'preview-only');
  await assert.rejects(gmailReviewService.resolve(owner, 'contest', { action: 'create', companyName: 'LeetCode', roleTitle: 'Intern', appliedDate, confirmedStage: 'OA_TEST' }), /contest or promotional/);
  const filtered = await gmailReviewService.list(owner, 0);
  assert.equal(filtered.items.some(item => item.id === 'contest' || item.id === 'promo'), false);
  assert.equal(user.preferences.gmailRetrieval.unmatchedIds!.includes('contest'), false);
  assert.equal(user.preferences.gmailRetrieval.unmatchedIds!.includes('promo'), false);
  const previewInput = { action: 'create', companyName: 'PreviewCo', roleTitle: 'Software Engineer Intern', appliedDate };
  await assert.rejects(gmailReviewService.resolve(owner, 'preview-only', previewInput), /Confirm its status/);
  assert.equal(creations, 1);
  const confirmed = await gmailReviewService.resolve(owner, 'preview-only', { ...previewInput, confirmedStage: 'REJECTED' });
  assert.equal(confirmed.stageApplied, true); assert.equal(rows.get('created-2')?.status, 'REJECTED');
  assert.ok([...events.values()].some(event => event.applicationId === 'created-2' && JSON.stringify(event.metadata).includes('confirmedByUser')));
  const clearId = '10000000-0000-4000-8000-000000000003', unclearId = '10000000-0000-4000-8000-000000000004', manualId = '10000000-0000-4000-8000-000000000005', editedId = '10000000-0000-4000-8000-000000000006';
  rows.set(clearId, makeRow(clearId)); rows.set(unclearId, makeRow(unclearId, owner, 'PreviewCo')); rows.set(manualId, makeRow(manualId)); rows.set(editedId, makeRow(editedId));
  events.set('newer-manual', { id: 'newer-manual', applicationId: manualId, eventType: 'STATUS_CHANGED', createdAt: now, description: 'Manual status change' });
  user.preferences.gmailRetrieval.reviewResolutions!.push(
    { id: 'legacy-clear', action: 'create', applicationId: clearId, at: now.toISOString() },
    { id: 'legacy-unclear', action: 'create', applicationId: unclearId, at: now.toISOString() },
    { id: 'legacy-manual', action: 'create', applicationId: manualId, at: now.toISOString() },
    { id: 'legacy-edited', action: 'create', applicationId: editedId, at: new Date(now.getTime() - 5000).toISOString() }
  );
  user.preferences.gmailRetrieval.pending = { kind: 'history', ids: ['saved-page-failure'], nextCursor: 'saved-cursor' };
  const reads = new Map<string, number>(); let failSavedPage = true;
  t.mock.method(gmailService, 'enrichMessageForClassification', async (_id: string, _email: string, message: ExtractedEmailMetadata) => message);
  t.mock.method(gmailService, 'fetchMessageMetadata', async (_owner: string, id: string) => {
    reads.set(id, (reads.get(id) || 0) + 1); if (id === 'saved-page-failure' && failSavedPage) throw new Error('Temporary Gmail failure'); return meta(id);
  });
  const recovered = await gmailService.syncMailbox(owner, 'fixture-lease');
  assert.equal(recovered.partial, true); assert.equal(rows.get(clearId)?.status, 'REJECTED'); assert.equal(rows.get(unclearId)?.status, 'APPLIED'); assert.equal(rows.get(manualId)?.status, 'APPLIED');
  assert.equal(creations, 2); assert.deepEqual(user.preferences.gmailRetrieval.pending?.ids, ['saved-page-failure']);
  assert.equal(rows.get(editedId)?.status, 'APPLIED'); assert.ok(user.preferences.gmailRetrieval.unmatchedIds?.includes('legacy-edited'));
  assert.ok(user.preferences.gmailRetrieval.unmatchedIds?.includes('legacy-unclear')); assert.equal(user.preferences.gmailRetrieval.unmatchedIds?.includes('legacy-clear'), false);
  assert.equal(reads.get('ignore'), undefined); assert.equal(reads.get('create'), undefined);
  const recoveryList = await gmailReviewService.list(owner, 0);
  const item = recoveryList.items.find(item => item.id === 'legacy-unclear'); assert.equal(item?.recovery, true); assert.equal(item?.suggestedApplicationId, unclearId); assert.equal(item?.companyName, 'PreviewCo');
  await assert.rejects(gmailReviewService.resolve(owner, 'legacy-unclear', { ...previewInput, confirmedStage: 'REJECTED' }), /existing card/);
  const corrected = await gmailReviewService.resolve(owner, 'legacy-unclear', { action: 'link', applicationId: unclearId, confirmedStage: 'REJECTED' });
  assert.equal(corrected.stageApplied, true); assert.equal(rows.get(unclearId)?.status, 'REJECTED'); assert.equal(creations, 2);
  const clearReads = reads.get('legacy-clear'); failSavedPage = false;
  await gmailService.syncMailbox(owner, 'fixture-lease');
  assert.equal(reads.get('legacy-clear'), clearReads); assert.equal(creations, 2);

  await t.test('a saved card keeps one identity through cold mail, confirmation, assessment, interview and offer conversations', async () => {
    t.mock.method(Date, 'now', () => now.getTime() + 120000);
    const journeyId = '10000000-0000-4000-8000-000000000007';
    const journey = makeRow(journeyId, owner, 'JourneyCo'); journey.companyDomain = 'journey.test'; rows.set(journeyId, journey);
    const message = (id: string, threadId: string, daysAgo: number, subject: string, snippet: string, sent = false): ExtractedEmailMetadata => ({
      ...meta(id), messageId: id, threadId, from: sent ? 'alias@example.test' : 'recruiter@journey.test', to: sent ? 'careers@journey.test' : user.email,
      subject, snippet, date: new Date(now.getTime() - daysAgo * 86400000), labels: sent ? ['SENT'] : ['INBOX'], automated: false
    });
    const queue = (email: ExtractedEmailMetadata) => {
      overrides.set(email.messageId, email);
      user.preferences.gmailRetrieval.unmatchedIds = [...(user.preferences.gmailRetrieval.unmatchedIds || []), email.messageId];
    };
    const sent = message('journey-sent', 'journey-cold', 6, 'Application for Software Engineer Intern at JourneyCo', 'I would welcome an interview.', true);
    queue(sent);
    const preview = await gmailReviewService.list(owner, user.preferences.gmailRetrieval.unmatchedIds!.indexOf(sent.messageId));
    assert.equal(preview.items[0].direction, 'sent'); assert.equal(preview.items[0].companyName, 'Journey');
    const initialReminder = journey.nextFollowUpDate;
    await gmailReviewService.resolve(owner, sent.messageId, { action: 'link', applicationId: journeyId, confirmedStage: 'APPLIED' });
    assert.equal(journey.status, 'APPLIED'); assert.equal(journey.lastOutboundDate?.toISOString(), sent.date.toISOString());
    assert.equal(journey.hasReply, false); assert.equal(journey.nextFollowUpDate, initialReminder);
    assert.equal(events.get(require('./gmail-rules.js').gmailEventId(owner, sent.messageId))?.eventType, 'EMAIL_SENT');
    const afterSentEvents = events.size;
    await gmailReviewService.resolve(owner, sent.messageId, { action: 'link', applicationId: journeyId, confirmedStage: 'APPLIED' });
    assert.equal(events.size, afterSentEvents);
    const acknowledge = message('journey-ack', 'journey-confirmation', 5, 'JourneyCo application received', 'Thank you for applying for the Software Engineer Intern role.');
    queue(acknowledge);
    await gmailReviewService.resolve(owner, acknowledge.messageId, { action: 'link', applicationId: journeyId, confirmedStage: 'APPLIED' });
    assert.equal(journey.hasReply, false); assert.equal(journey.gmailThreadId, 'journey-cold');
    const assessment = message('journey-assessment', 'journey-assessment-thread', 4, 'JourneyCo Software Engineer Intern assessment', 'Complete your coding assessment.');
    queue(assessment);
    await gmailReviewService.resolve(owner, assessment.messageId, { action: 'link', applicationId: journeyId, confirmedStage: 'OA_TEST' });
    assert.equal(journey.status, 'OA_TEST'); assert.equal(journey.hasReply, true); assert.equal(journey.nextFollowUpDate, null);
    const interview = message('journey-interview', 'journey-interview-thread', 3, 'JourneyCo Software Engineer Intern interview invitation', 'We invite you to an interview.');
    queue(interview);
    await gmailReviewService.resolve(owner, interview.messageId, { action: 'link', applicationId: journeyId, confirmedStage: 'INTERVIEW' });
    assert.equal(journey.status, 'INTERVIEW');
    const reply = { ...message('journey-reply', 'journey-assessment-thread', 2, 'Re: Thanks', 'Thanks, we will be in touch.'), from: 'person@gmail.com' };
    assert.equal((await gmailService.processInboundStageProgression(owner, user.email, reply)).applicationId, journeyId);
    assert.equal(journey.lastInboundDate?.toISOString(), reply.date.toISOString());
    const offer = message('journey-offer', 'journey-offer-thread', 1, 'JourneyCo Software Engineer Intern offer', 'We are pleased to offer you the position.');
    queue(offer);
    await gmailReviewService.resolve(owner, offer.messageId, { action: 'link', applicationId: journeyId, confirmedStage: 'OFFER' });
    assert.equal(journey.status, 'OFFER');
    const olderSent = message('journey-older-sent', 'journey-other-sent', 7, 'Application for Software Engineer Intern at JourneyCo', 'I would welcome an interview.', true);
    queue(olderSent);
    await gmailReviewService.resolve(owner, olderSent.messageId, { action: 'link', applicationId: journeyId, confirmedStage: 'APPLIED' });
    assert.equal(journey.status, 'OFFER'); assert.equal(journey.lastOutboundDate?.toISOString(), sent.date.toISOString());
    const wrongDecision = message('journey-wrong-decision', 'journey-other-sent', 0, 'Interview availability', 'I can attend.', true);
    queue(wrongDecision);
    await assert.rejects(gmailReviewService.resolve(owner, wrongDecision.messageId, { action: 'link', applicationId: journeyId, confirmedStage: 'OFFER' }), /cannot establish an employer decision/);
    const wrongRole = message('journey-wrong-role', 'journey-wrong-role-thread', 1, 'JourneyCo Data Engineer interview invitation', 'Interview for the Data Engineer role.');
    queue(wrongRole);
    await assert.rejects(gmailReviewService.resolve(owner, wrongRole.messageId, { action: 'link', applicationId: journeyId, confirmedStage: 'INTERVIEW' }), /different role/);
    assert.equal(creations, 2, 'the saved card was reused throughout');
    assert.equal([...threads.links.values()].filter(link => link.applicationId === journeyId).length, 6);
    journey.isArchived = true;
    assert.equal((await gmailService.processGmailMessage(user, { ...reply, messageId: 'archived-extra-reply' })).created, false);
    assert.equal((await gmailService.processGmailMessage(user, { ...reply, messageId: 'archived-extra-reply' })).updated, false);
    const newSent = { ...message('new-reviewed-sent', 'new-reviewed-sent-thread', 2, 'Application for Software Engineer Intern at AnotherCo', 'My application.', true), to: 'careers@another.test' };
    queue(newSent);
    const newCard = await gmailReviewService.resolve(owner, newSent.messageId, { action: 'create', companyName: 'AnotherCo', roleTitle: 'Software Engineer Intern', appliedDate });
    assert.equal(rows.get(newCard.applicationId!)?.lastOutboundDate?.toISOString(), newSent.date.toISOString());
    assert.equal(rows.get(newCard.applicationId!)?.hasReply, false);
    const newEvent = events.get(require('./gmail-rules.js').gmailEventId(owner, newSent.messageId));
    assert.equal(newEvent?.eventType, 'EMAIL_SENT'); assert.equal(newEvent?.createdAt.toISOString(), newSent.date.toISOString());
    const newAck = message('new-reviewed-ack', 'new-reviewed-ack-thread', 2, 'AcknowledgedCo application received', 'Thank you for applying for the Software Engineer Intern role.');
    queue(newAck);
    const acknowledged = await gmailReviewService.resolve(owner, newAck.messageId, { action: 'create', companyName: 'AcknowledgedCo', roleTitle: 'Software Engineer Intern', appliedDate, confirmedStage: 'APPLIED' });
    assert.equal(rows.get(acknowledged.applicationId!)?.hasReply, false);
    assert.equal(events.get(require('./gmail-rules.js').gmailEventId(owner, newAck.messageId))?.eventType, 'APPLICATION_ACKNOWLEDGED');
    const unrelated = await gmailService.processGmailMessage(user, { ...reply, messageId: 'unrelated-short-reply', threadId: 'unrelated-conversation' });
    assert.equal(unrelated.created, false); assert.equal(unrelated.updated, false);
  });
});
