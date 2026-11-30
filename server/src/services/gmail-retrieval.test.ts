import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import type { ExtractedEmailMetadata, PreparedApplication } from './gmail.service.js';
import { gmailEventId, emailStage, transactionalEmail, applicationAcknowledgement } from './gmail-rules.js';
import { retrievalState, publicPreferences } from './gmail-retrieval-state.js';

test('Gmail rules distinguish recruitment from bank names, rescheduling and acknowledgements', () => {
  assert.equal(transactionalEmail('recruiter@bank.test', 'Bank interview invitation'), false);
  assert.equal(transactionalEmail('careers@google.com', 'Google application received'), false);
  assert.equal(transactionalEmail('billing@shop.test', 'Payment receipt'), true);
  assert.equal(emailStage('Unfortunately we must reschedule your interview', ''), 'INTERVIEW');
  assert.equal(emailStage('We are not moving forward with your application', ''), 'REJECTED');
  assert.equal(emailStage('Your application was received', ''), null);
  assert.equal(applicationAcknowledgement('Thank you for applying', ''), true);
  assert.equal(gmailEventId('a', 'm'), gmailEventId('a', 'm'));
  assert.notEqual(gmailEventId('a', 'm'), gmailEventId('b', 'm'));
  assert.deepEqual(publicPreferences({ targetRole: 'Engineer', gmailRetrieval: { cursor: 'private' } }), { targetRole: 'Engineer' });
  assert.equal(retrievalState({ gmailRetrieval: { cursor: 'broken' } }), null);
});

test('bounded retrieval retries failures, resumes pages, checks archived mail and stops at 500 initial messages', async t => {
  const user = { id: 'a', email: 'a@example.test', encryptedGoogleToken: 'fixture', preferences: {} as Record<string, unknown> };
  let listCalls = 0;
  let historyCalls = 0;
  let failMetadata = true;
  let failHistoryMetadata = false;
  const processed: string[] = [];
  const meta = (id: string): ExtractedEmailMetadata => ({ messageId: id, threadId: id, from: 'jobs@acme.test', to: user.email, subject: 'Interview', snippet: '', date: new Date(), labels: [], automated: false, bulk: false, companyName: 'Acme', isLikelyJobApplication: false });
  const gmail = { users: {
    getProfile: async () => ({ data: { historyId: '100' } }),
    messages: { list: async (args: { maxResults: number; labelIds?: string[]; q?: string }) => {
      listCalls++; assert.equal(args.maxResults, 100); assert.equal(args.labelIds, undefined); assert.equal(args.q, undefined);
      return { data: { messages: Array.from({ length: 100 }, (_, i) => ({ id: `p${listCalls}-${i}` })), nextPageToken: `page${listCalls}` } };
    } },
    history: { list: async (args: { startHistoryId: string; labelId?: string }) => {
      historyCalls++; assert.equal(args.startHistoryId, historyCalls === 1 ? '100' : String(99 + historyCalls)); assert.equal(args.labelId, undefined);
      return { data: { historyId: String(100 + historyCalls), history: [{ messagesAdded: [{ message: { id: `archived-${historyCalls}` } }] }] } };
    } }
  } };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: {
      user: { findUnique: async () => user }, application: { findMany: async () => [] },
      $executeRaw: async (_parts: TemplateStringsArray, ...values: unknown[]) => { user.preferences.gmailRetrieval = JSON.parse(String(values[0])); return 1; }
    } }],
    ['googleapis', { google: { auth: { OAuth2: class { setCredentials() {} } }, gmail: () => gmail } }],
    ['../config/env.js', { env: {} }],
    ['./crypto.service.js', { cryptoService: { decrypt: () => 'fixture' } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier), previous = require.cache[id], replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./gmail.service.js'), previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { GmailService } = require('./gmail.service.js') as typeof import('./gmail.service.js');
  const service = new GmailService();
  t.mock.method(service, 'fetchMessageMetadata', async (_user: string, messageId: string) => {
    if (failMetadata && messageId === 'p1-0') throw new Error('Temporary Gmail failure');
    if (failHistoryMetadata && messageId.startsWith('archived-')) throw new Error('Temporary history message failure');
    if (messageId === 'p1-1') return { ...meta(messageId), date: new Date(Date.now() - 46 * 86_400_000) };
    return meta(messageId);
  });
  t.mock.method(service, 'processGmailMessage', async (_user: { id: string }, message: ExtractedEmailMetadata) => {
    const defer = message.messageId === 'p1-2' && !processed.includes(message.messageId);
    processed.push(message.messageId);
    return { created: false, updated: false, unmatchedStage: defer };
  });
  const first = await service.syncMailbox('a', 'lease');
  assert.equal(first.partial, true); assert.equal(first.hasMore, true); assert.equal(historyCalls, 0);
  assert.equal(retrievalState(user.preferences)?.cursor, '100');
  assert.deepEqual(retrievalState(user.preferences)?.pending?.ids, ['p1-0']);
  failMetadata = false;
  for (let i = 0; i < 4; i++) await service.syncMailbox('a', 'lease');
  const completed = retrievalState(user.preferences);
  assert.equal(listCalls, 5); assert.equal(completed?.snapshotComplete, true); assert.equal(completed?.initialLimitReached, true);
  assert.equal(new Set(processed.filter(id => id.startsWith('p'))).size, 499);
  assert.equal(processed.includes('p1-1'), false);
  assert.equal(processed.filter(id => id === 'p1-2').length, 2);
  assert.ok(processed.some(id => id.startsWith('archived-')));
  await service.syncMailbox('a', 'lease'); assert.equal(listCalls, 5);
  const beforeFailure = retrievalState(user.preferences)?.cursor;
  failHistoryMetadata = true;
  const failedDelta = await service.syncMailbox('a', 'lease');
  assert.equal(failedDelta.partial, true);
  assert.equal(retrievalState(user.preferences)?.cursor, beforeFailure);
  assert.equal(retrievalState(user.preferences)?.pending?.kind, 'history');
  failHistoryMetadata = false;
  const retriedDelta = await service.syncMailbox('a', 'lease');
  assert.equal(retriedDelta.partial, false);
  assert.notEqual(retrievalState(user.preferences)?.cursor, beforeFailure);
});

test('fresh locked stages resist older messages, acknowledgements retain reminders, retries deduplicate and ambiguous roles stay unmatched', async t => {
  const app = { id: 'app', userId: 'a', companyName: 'Acme', companyDomain: 'acme.test', roleTitle: 'Software Engineer', status: 'APPLIED', gmailThreadId: 'thread', appliedDate: new Date('2026-01-01'), lastInboundDate: null as Date | null, nextFollowUpDate: new Date('2026-02-01'), hasReply: false };
  const events = new Map<string, { description: string; metadata: unknown }>();
  const transaction = {
    $queryRaw: async () => [{ id: 'app' }],
    application: { findFirst: async () => ({ ...app }), update: async (args: { data: Record<string, unknown> }) => Object.assign(app, args.data) },
    timelineEvent: { findUnique: async (args: { where: { id: string } }) => events.get(args.where.id), create: async (args: { data: { id: string; description: string; metadata: unknown } }) => { events.set(args.data.id, args.data); return args.data; } }
  };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: { $transaction: async (fn: (value: typeof transaction) => Promise<unknown>) => fn(transaction) } }],
    ['../config/env.js', { env: {} }],
    ['./crypto.service.js', { cryptoService: { safeDecrypt: (value: string) => value, encrypt: (value: string) => `encrypted:${Buffer.from(value).toString('base64')}` } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier), previous = require.cache[id], replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./gmail.service.js'), previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { GmailService } = require('./gmail.service.js') as typeof import('./gmail.service.js');
  const service = new GmailService();
  const cached: PreparedApplication[] = [{ ...app, status: 'APPLIED', decryptedCompanyName: 'Acme' }];
  assert.equal(service.parsePortalApplication('jobs@naukri.com', 'me@example.test', 'Application for Software Engineer at NashTech has been received').companyName, 'NashTech');
  assert.equal(service.parsePortalApplication('jobs@indeed.com', 'me@example.test', 'Application submitted', 'The following items were sent to Acme. Good luck').roleTitle, 'Role not specified');
  assert.equal(service.parsePortalApplication('careers@google.com', 'me@example.test', 'Thank you for applying to Google').companyName, 'Google');
  const message: ExtractedEmailMetadata = { messageId: 'ack', threadId: 'thread', from: 'jobs@acme.test', to: 'me@example.test', subject: 'Application received', snippet: '', date: new Date('2026-01-02'), labels: [], automated: true, bulk: false, companyName: 'Acme', isLikelyJobApplication: true };
  await service.processInboundStageProgression('a', 'me@example.test', message, cached);
  assert.equal(app.hasReply, false); assert.ok(app.nextFollowUpDate);
  const interview = { ...message, messageId: 'interview', subject: 'Software Engineer interview invitation', date: new Date('2026-01-05') };
  await service.processInboundStageProgression('a', 'me@example.test', interview, cached);
  assert.equal(app.status, 'INTERVIEW'); assert.equal(app.nextFollowUpDate, null);
  await service.processInboundStageProgression('a', 'me@example.test', { ...message, messageId: 'oa', subject: 'Complete your online assessment', date: new Date('2026-01-03') }, cached);
  await service.processInboundStageProgression('a', 'me@example.test', interview, cached);
  assert.equal(app.status, 'INTERVIEW'); assert.equal(events.size, 2);
  for (const event of events.values()) { assert.ok(event.description.startsWith('encrypted:')); assert.equal(JSON.stringify(event.metadata).includes('acme'), false); }
  const roles = [...cached, { ...cached[0], id: 'other', roleTitle: 'Data Engineer', gmailThreadId: 'other-thread' }];
  assert.equal(await service.findMatchingApplication('a', { ...message, threadId: 'new', subject: 'Acme interview' }, roles), null);
  assert.equal((await service.findMatchingApplication('a', { ...message, threadId: 'new', subject: 'Acme Data Engineer interview' }, roles))?.id, 'other');
  assert.deepEqual(await service.processGmailMessage({ id: 'a', email: 'me@example.test', preferences: {} }, message, cached, new Set(['thread'])), { created: false, updated: false });
});
