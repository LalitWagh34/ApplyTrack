import assert from 'node:assert/strict';
import Module from 'node:module';
import test, { TestContext } from 'node:test';
import { AiError } from '../../services/ai-provider.service.js';

function fixture(t: TestContext, count = 0) {
  const application = { id: 'application-a', userId: 'account-a', companyName: 'Acme', roleTitle: 'Engineer',
    notes: null, gmailThreadId: 'thread', followUpCount: count, status: 'INTERVIEW', hasReply: false, isArchived: false,
    nextFollowUpDate: new Date(Date.now() - 86400000) as Date | null, version: 0,
    lastInboundDate: null as Date | null, assessmentSubmittedAt: null as Date | null, interviewCompletedAt: null as Date | null };
  const logs = new Map<string, { id: string; applicationId: string; draftBody: string | null }>();
  const events: string[] = [];
  let denied = false;
  let race: (() => void) | null = null;
  let concurrentState: typeof application | null = null;
  const findFirst = async (args: { where: { id: string; userId: string } }) => args.where.id === application.id && args.where.userId === application.userId && !application.isArchived ? { ...application } : null;
  const transaction = {
    user: { findUnique: async () => ({ preferences: { followUpCadenceDays: 7 } }) },
    application: { findFirst, updateMany: async (args: {
      where: { id: string; userId: string; followUpCount?: number; hasReply?: boolean; status?: string; version: number };
      data: { followUpCount?: number; nextFollowUpDate: Date | null; version: { increment: number } };
    }) => {
      if (race) { race(); race = null; concurrentState = { ...application }; }
      if (args.where.version !== application.version || application.isArchived
        || args.where.followUpCount !== undefined && args.where.followUpCount !== application.followUpCount) return { count: 0 };
      const { version, ...data } = args.data;
      Object.assign(application, data); application.version += version.increment;
      events.push('updated'); return { count: 1 };
    } },
    followUpLog: {
      findUnique: async (args: { where: { id: string } }) => logs.get(args.where.id) ?? null,
      create: async (args: { data: { id: string; applicationId: string; draftBody: string | null } }) => { logs.set(args.data.id, args.data); events.push('logged'); return args.data; }
    },
    timelineEvent: { create: async (args: { data: { description: string } }) => { events.push(args.data.description); return args.data; } }
  };
  const replacements: Array<[string, unknown]> = [
    ['@applytrack/database', { ApplicationStatus: { OFFER: 'OFFER', REJECTED: 'REJECTED' }, prisma: {
      application: { findFirst, findMany: async () => [{ ...application }] }, user: { findUnique: async () => ({ fullName: 'Alex', preferences: {} }) },
      $transaction: async (operation: (value: typeof transaction) => Promise<unknown>) => {
        const before = { ...application }; const beforeLogs = new Map(logs); const beforeEvents = events.length;
        concurrentState = null;
        try { return await operation(transaction); }
        catch (error) { Object.assign(application, concurrentState || before); logs.clear(); for (const [id, log] of beforeLogs) logs.set(id, log); events.length = beforeEvents; throw error; }
      }
    } }],
    ['../../services/crypto.service.js', { cryptoService: { safeDecrypt: (value: string | null) => value, encrypt: (value: string) => `encrypted:${value}` } }],
    ['../../services/ai-generation.service.js', { generateAiJson: async (_user: string, options: { mode: string }) => {
      if (options.mode === 'template') return null;
      events.push('ai'); if (denied) throw new AiError('Your daily AI allowance is used up.', 429);
      return { subject: 'Following up', body: 'Please let me know about the next steps.' };
    } }]
  ];
  for (const [name, exports] of replacements) {
    const id = require.resolve(name), previous = require.cache[id];
    const replacement = new Module(id); replacement.filename = id; replacement.loaded = true; replacement.exports = exports;
    require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./followups.service.js'), previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { FollowUpsService } = require('./followups.service.js') as typeof import('./followups.service.js');
  return { service: new FollowUpsService(), application, logs, events, deny: () => { denied = true; }, raceWith: (operation: () => void) => { race = operation; } };
}

test('exhausted shared AI returns an allowance error; explicit templates remain available without an AI attempt', async t => {
  const state = fixture(t); state.deny();
  await assert.rejects(state.service.generateContextualDraft('account-a', 'application-a', 'polite_nudge', { mode: 'free' }), (error: unknown) => error instanceof AiError && error.statusCode === 429);
  state.events.length = 0;
  const template = await state.service.generateContextualDraft('account-a', 'application-a', 'value_add', { mode: 'template' });
  assert.equal(template?.isAiGenerated, false); assert.deepEqual(state.events, []);
  assert.doesNotMatch(template?.body || '', /recently shipped/);
});

test('sent retries write one encrypted log and preserve the application stage', async t => {
  const state = fixture(t, 2);
  await state.service.logFollowUpSent('account-a', 'application-a', 'request-a', 2, 'Private message', 0);
  await state.service.logFollowUpSent('account-a', 'application-a', 'request-a', 2, 'Private message', 0);
  assert.equal(state.application.followUpCount, 3); assert.equal(state.application.status, 'INTERVIEW');
  assert.equal(state.application.nextFollowUpDate, null); assert.equal(state.logs.size, 1);
  assert.equal(state.logs.get('request-a')?.draftBody, 'encrypted:Private message');
  assert.equal(state.events.filter(value => value === 'updated').length, 1);
  assert.ok(state.events.includes('Follow-up #3 marked as sent by user'));
});

test('stale confirmations and another account cannot create additional sent logs', async t => {
  const state = fixture(t);
  await state.service.logFollowUpSent('account-a', 'application-a', 'request-a', 0, 'First', 0);
  await assert.rejects(state.service.logFollowUpSent('account-a', 'application-a', 'request-b', 0, 'Duplicate', 1), /count changed/);
  assert.equal(await state.service.logFollowUpSent('account-b', 'application-a', 'request-c', 1, 'Foreign'), null);
  assert.equal(state.logs.size, 1); assert.equal(state.application.followUpCount, 1);
  assert.ok(state.application.nextFollowUpDate && state.application.nextFollowUpDate.getTime() > Date.now());
});

test('replied and closed applications reject new sent confirmations', async t => {
  const state = fixture(t); state.application.hasReply = true;
  await assert.rejects(state.service.logFollowUpSent('account-a', 'application-a', 'request-a', 0, 'Text'), /no longer needs/);
  state.application.hasReply = false; state.application.status = 'REJECTED';
  await assert.rejects(state.service.logFollowUpSent('account-a', 'application-a', 'request-b', 0, 'Text'), /no longer needs/);
  assert.equal(state.logs.size, 0);
});

test('Ghosted and completed tasks never appear as recruiter reminders or generate new drafts', async t => {
  const state = fixture(t);
  for (const status of ['OFFER', 'REJECTED', 'GHOSTED']) {
    state.application.status = status;
    assert.deepEqual(await state.service.getPendingFollowUps('account-a'), []);
    await assert.rejects(state.service.generateContextualDraft('account-a', 'application-a', 'polite_nudge', { mode: 'template' }), /no longer needs/);
    await assert.rejects(state.service.logFollowUpSent('account-a', 'application-a', status, 0, 'Text', 0), /no longer needs/);
  }
  state.application.status = 'OA_TEST'; state.application.assessmentSubmittedAt = new Date();
  assert.deepEqual(await state.service.getPendingFollowUps('account-a'), []);
  state.application.assessmentSubmittedAt = null; state.application.status = 'INTERVIEW'; state.application.interviewCompletedAt = new Date();
  assert.deepEqual(await state.service.getPendingFollowUps('account-a'), []);
  assert.equal(state.logs.size, 0);
});

test('snooze rejects stale versions and races without overwriting a new reply or stage', async t => {
  const state = fixture(t);
  await assert.rejects(state.service.dismissReminder('account-a', 'application-a', 7), /changed/);
  state.raceWith(() => { state.application.hasReply = true; state.application.nextFollowUpDate = null; state.application.version++; });
  await assert.rejects(state.service.dismissReminder('account-a', 'application-a', 7, 0), /changed/);
  assert.equal(state.application.hasReply, true); assert.equal(state.application.nextFollowUpDate, null); assert.equal(state.events.length, 0);
  state.application.hasReply = false; state.application.nextFollowUpDate = new Date(Date.now() - 1000);
  const version = state.application.version;
  const snoozed = await state.service.dismissReminder('account-a', 'application-a', 7, version);
  assert.equal(snoozed?.version, version + 1);
  assert.ok(snoozed?.nextFollowUpDate && snoozed.nextFollowUpDate.getTime() > Date.now());
  await assert.rejects(state.service.dismissReminder('account-a', 'application-a', 7, version), /changed/);
  assert.equal(state.events.filter(event => event.startsWith('Follow-up snoozed')).length, 1);
});

test('sent confirmation detects stage changes even when the follow-up count is unchanged', async t => {
  const state = fixture(t);
  state.application.status = 'OA_TEST'; state.application.version = 1;
  await assert.rejects(state.service.logFollowUpSent('account-a', 'application-a', 'old-stage', 0, 'Text', 0), /changed/);
  state.raceWith(() => { state.application.status = 'GHOSTED'; state.application.version++; });
  await assert.rejects(state.service.logFollowUpSent('account-a', 'application-a', 'race', 0, 'Text', 1), /count changed/);
  assert.equal(state.application.status, 'GHOSTED'); assert.equal(state.logs.size, 0);
});

test('an explicitly scheduled check-in can follow an older reply without changing reply history', async t => {
  const state = fixture(t);
  state.application.hasReply = true;
  state.application.lastInboundDate = new Date(Date.now() - 3 * 86400000);
  assert.equal((await state.service.getPendingFollowUps('account-a')).length, 1);
  await state.service.logFollowUpSent('account-a', 'application-a', 'explicit', 0, 'Check-in', 0);
  assert.equal(state.application.hasReply, true);
  state.application.nextFollowUpDate = null; state.application.lastInboundDate = new Date(); state.application.version++;
  await assert.rejects(state.service.logFollowUpSent('account-a', 'application-a', 'after-reply', 1, 'Stale', 1), /no longer needs/);
});
