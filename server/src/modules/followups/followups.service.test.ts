import assert from 'node:assert/strict';
import Module from 'node:module';
import test, { TestContext } from 'node:test';
import { AiError } from '../../services/ai-provider.service.js';

function fixture(t: TestContext, count = 0) {
  const application = { id: 'application-a', userId: 'account-a', companyName: 'Acme', roleTitle: 'Engineer',
    notes: null, gmailThreadId: 'thread', followUpCount: count, status: 'INTERVIEW', hasReply: false, isArchived: false,
    nextFollowUpDate: null as Date | null };
  const logs = new Map<string, { id: string; applicationId: string; draftBody: string | null }>();
  const events: string[] = [];
  let denied = false;
  const findFirst = async (args: { where: { id: string; userId: string } }) => args.where.id === application.id && args.where.userId === application.userId ? { ...application } : null;
  const transaction = {
    user: { findUnique: async () => ({ preferences: { followUpCadenceDays: 7 } }) },
    application: { findFirst, updateMany: async (args: {
      where: { id: string; userId: string; followUpCount: number; hasReply: boolean; status: { notIn: string[] } };
      data: { followUpCount: number; nextFollowUpDate: Date | null };
    }) => {
      assert.equal(args.where.hasReply, false);
      assert.deepEqual(args.where.status.notIn, ['OFFER', 'REJECTED']);
      if (args.where.followUpCount !== application.followUpCount) return { count: 0 };
      Object.assign(application, args.data); events.push('updated'); return { count: 1 };
    } },
    followUpLog: {
      findUnique: async (args: { where: { id: string } }) => logs.get(args.where.id) ?? null,
      create: async (args: { data: { id: string; applicationId: string; draftBody: string | null } }) => { logs.set(args.data.id, args.data); events.push('logged'); return args.data; }
    },
    timelineEvent: { create: async (args: { data: { description: string } }) => { events.push(args.data.description); return args.data; } }
  };
  const replacements: Array<[string, unknown]> = [
    ['@applytrack/database', { ApplicationStatus: { OFFER: 'OFFER', REJECTED: 'REJECTED' }, prisma: {
      application: { findFirst }, user: { findUnique: async () => ({ fullName: 'Alex', preferences: {} }) },
      $transaction: async (operation: (value: typeof transaction) => Promise<unknown>) => {
        const before = { ...application }; const beforeLogs = new Map(logs); const beforeEvents = events.length;
        try { return await operation(transaction); }
        catch (error) { Object.assign(application, before); logs.clear(); for (const [id, log] of beforeLogs) logs.set(id, log); events.length = beforeEvents; throw error; }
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
  return { service: new FollowUpsService(), application, logs, events, deny: () => { denied = true; } };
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
  await state.service.logFollowUpSent('account-a', 'application-a', 'request-a', 2, 'Private message');
  await state.service.logFollowUpSent('account-a', 'application-a', 'request-a', 2, 'Private message');
  assert.equal(state.application.followUpCount, 3); assert.equal(state.application.status, 'INTERVIEW');
  assert.equal(state.application.nextFollowUpDate, null); assert.equal(state.logs.size, 1);
  assert.equal(state.logs.get('request-a')?.draftBody, 'encrypted:Private message');
  assert.equal(state.events.filter(value => value === 'updated').length, 1);
  assert.ok(state.events.includes('Follow-up #3 marked as sent by user'));
});

test('stale confirmations and another account cannot create additional sent logs', async t => {
  const state = fixture(t);
  await state.service.logFollowUpSent('account-a', 'application-a', 'request-a', 0, 'First');
  await assert.rejects(state.service.logFollowUpSent('account-a', 'application-a', 'request-b', 0, 'Duplicate'), /count changed/);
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
