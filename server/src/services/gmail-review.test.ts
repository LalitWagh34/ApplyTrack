import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import { classifyGmailFailure, gmailFailure } from './gmail-diagnostics.js';
import { pruneGmailReview, retrievalState, GMAIL_REVIEW_RETENTION_MS, type GmailRetrievalState } from './gmail-retrieval-state.js';
import type { ExtractedEmailMetadata } from './gmail.service.js';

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

test('review is owner-scoped, atomic and idempotent; creates encrypt fields, links respect chronology, and ignore never calls Gmail', async t => {
  const encode = (value: string) => `vault:${value}`;
  const owner = 'review-owner';
  const user = { id: owner, encryptedGoogleToken: 'fixture', preferences: { targetRole: 'Engineer', gmailRetrieval: {} as GmailRetrievalState } };
  const now = new Date(); const mailDate = new Date(now.getTime() - 2 * 86_400_000); const appliedDate = new Date(now.getTime() - 10 * 86_400_000).toISOString().slice(0, 10);
  user.preferences.gmailRetrieval = { cursor: '100', cutoff: new Date(now.getTime() - 45 * 86_400_000).toISOString(), classificationVersion: 2, snapshotComplete: true, snapshotPages: 5, unmatchedIds: ['ignore', 'create', 'link', 'foreign', 'archived', 'busy', 'rollback'] };
  interface Row { id: string; userId: string; companyName: string; roleTitle: string; companyDomain: string | null; gmailThreadId: string | null; status: string; appliedDate: Date; updatedAt: Date; isArchived: boolean; lastInboundDate: Date | null; hasReply: boolean; nextFollowUpDate: Date | null }
  interface Event { id: string; applicationId: string; eventType: string; createdAt: Date; description: string; metadata?: unknown }
  interface Where { id?: string; userId?: string; gmailThreadId?: string; isArchived?: boolean }
  const rows = new Map<string, Row>(); const events = new Map<string, Event>();
  const makeRow = (id: string, userId = owner, company = 'Agoda'): Row => ({ id, userId, companyName: encode(company), roleTitle: encode('Software Engineer Intern'), companyDomain: 'agoda.test', gmailThreadId: null, status: 'APPLIED', appliedDate: new Date(appliedDate), updatedAt: now, isArchived: false, lastInboundDate: null, hasReply: false, nextFollowUpDate: now });
  const linkId = '10000000-0000-4000-8000-000000000001', foreignId = '10000000-0000-4000-8000-000000000002';
  rows.set(linkId, makeRow(linkId, owner, 'OtherCo')); rows.set(foreignId, makeRow(foreignId, 'other'));
  const archived = makeRow('archived-row', owner, 'DismissedCo'); archived.isArchived = true; rows.set(archived.id, archived);
  let lease: Date | null = null, creations = 0, fetches = 0, failUpdate = false;
  const matches = (row: Row, where: Where) => Object.entries(where).every(([key, value]) => row[key as keyof Row] === value);
  const application = {
    findFirst: async ({ where }: { where: Where }) => [...rows.values()].find(row => matches(row, where)) || null,
    findMany: async ({ where }: { where: Where }) => [...rows.values()].filter(row => matches(row, where)),
    create: async ({ data }: { data: Partial<Row> & { timeline: { create: Omit<Event, 'createdAt' | 'applicationId'> } } }) => {
      creations++; const row = Object.assign(makeRow(`created-${creations}`), data); rows.set(row.id, row);
      events.set(data.timeline.create.id, { ...data.timeline.create, applicationId: row.id, createdAt: now }); return row;
    },
    update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
      if (failUpdate) throw Object.assign(new Error('private db connection string'), { code: 'P2024' });
      const row = rows.get(where.id); assert.ok(row); return Object.assign(row, data);
    }
  };
  const transaction = {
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
    ['@applytrack/database', { prisma: { application, user: { findFirst: async ({ where }: { where: { id: string } }) => where.id === owner ? user : null },
      $transaction: (fn: (client: typeof transaction) => Promise<unknown>) => {
        const result = serial.then(async () => {
          const rowSnapshot = structuredClone(rows), eventSnapshot = structuredClone(events), preferences = structuredClone(user.preferences), previousCreations = creations;
          try { return await fn(transaction); } catch (error) { rows.clear(); for (const [id, row] of rowSnapshot) rows.set(id, row); events.clear(); for (const [id, event] of eventSnapshot) events.set(id, event); user.preferences = preferences; creations = previousCreations; throw error; }
        }); serial = result.then(() => {}, () => {}); return result;
      } }, ApplicationStatus: { APPLIED: 'APPLIED', OA_TEST: 'OA_TEST', INTERVIEW: 'INTERVIEW', OFFER: 'OFFER', REJECTED: 'REJECTED', GHOSTED: 'GHOSTED' } }],
    ['../config/env.js', { env: {} }],
    ['./crypto.service.js', { cryptoService: { encrypt: encode, safeDecrypt: (value: string) => value?.replace(/^vault:/, '') } }]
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
    subject: id === 'contest' ? 'LeetCode Weekly Contest coding challenge' : id === 'promo' ? 'Free interview preparation masterclass' : id === 'preview-only' ? 'Regarding your Application to PreviewCo' : `${id === 'archived' ? 'DismissedCo' : id === 'link' ? 'OtherCo' : 'Agoda'} Software Engineer Intern application outcome`,
    snippet: id === 'contest' || id === 'promo' ? 'Join our event and improve your skills.' : id === 'preview-only' ? 'Thank you for your interest. Read the original email for the outcome.' : 'We will not be moving forward with your application.', date: mailDate, companyName: 'Agoda', labels: [], automated: true, bulk: false, isLikelyJobApplication: false });
  t.mock.method(gmailService, 'fetchReviewMetadata', async (_user: string, ids: string[]) => { fetches++; return ids.map(id => ({ id, meta: meta(id), error: null })); });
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
  await assert.rejects(gmailReviewService.resolve(owner, 'rollback', { action: 'create', companyName: 'RollbackCo', roleTitle: 'Software Engineer Intern', appliedDate }), /private db/);
  assert.equal(creations, 1); assert.ok(user.preferences.gmailRetrieval.unmatchedIds?.includes('rollback'));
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
});
