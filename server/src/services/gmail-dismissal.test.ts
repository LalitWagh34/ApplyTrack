import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import { wasGmailApplicationDismissed, type DismissedGmailApplication, type GmailApplicationIdentity } from './gmail-dismissal.js';
import type { ExtractedEmailMetadata } from './gmail.service.js';

const dismissed: DismissedGmailApplication = {
  companyName: 'Acme, Inc.', companyDomain: 'acme.test', roleTitle: 'Software Engineer', updatedAt: new Date('2026-11-20T12:00:00Z')
};
const identity: GmailApplicationIdentity = {
  companyName: 'Acme', companyDomain: 'acme.test', roleTitle: 'Software Engineer', date: new Date('2026-11-19T12:00:00Z'), text: ''
};

test('dismissal matches old company/role mail across formatting and sent subject wrappers', () => {
  assert.equal(wasGmailApplicationDismissed(identity, dismissed), true);
  assert.equal(wasGmailApplicationDismissed({ ...identity, roleTitle: 'Re: Application for Software Engineer at Acme' }, dismissed), true);
  assert.equal(wasGmailApplicationDismissed({ ...identity, date: dismissed.updatedAt }, dismissed), true);
  assert.equal(wasGmailApplicationDismissed({ ...identity, date: new Date('2026-11-21') }, dismissed), false);
  assert.equal(wasGmailApplicationDismissed({ ...identity, roleTitle: 'Data Engineer' }, dismissed), false);
  assert.equal(wasGmailApplicationDismissed({ ...identity, companyName: 'Other', companyDomain: 'other.test' }, dismissed), false);
  assert.equal(wasGmailApplicationDismissed({ ...identity, date: new Date('invalid') }, dismissed), false);
});

test('unspecified roles never suppress a known different role at the same company', () => {
  const unknown = { ...dismissed, roleTitle: 'Role via LinkedIn' };
  assert.equal(wasGmailApplicationDismissed(identity, unknown), false);
  assert.equal(wasGmailApplicationDismissed({ ...identity, roleTitle: 'Role not specified' }, unknown), true);
  assert.equal(wasGmailApplicationDismissed({ ...identity, roleTitle: 'Role not specified' }, dismissed), false);
  assert.equal(wasGmailApplicationDismissed({ ...identity, roleTitle: 'Role not specified', text: 'Your Software Engineer application was received' }, dismissed), true);
});

test('single and bulk deletion prevent cross-thread reimports; fresh roles, later applications and other owners remain eligible', async t => {
  interface Row {
    id: string; userId: string; companyName: string; companyDomain: string | null; roleTitle: string;
    gmailThreadId: string | null; isArchived: boolean; updatedAt: Date; status: 'APPLIED';
  }
  interface Where { id?: string | { in: string[] }; userId?: string; isArchived?: boolean; gmailThreadId?: string }
  const encode = (value: string) => `vault:${value}`;
  const rows: Row[] = [
    { id: 'single', userId: 'owner', companyName: encode('Acme'), companyDomain: 'acme.test', roleTitle: encode('Software Engineer'), gmailThreadId: 'original', isArchived: false, updatedAt: new Date('2026-11-01'), status: 'APPLIED' },
    { id: 'bulk', userId: 'owner', companyName: encode('Acme'), companyDomain: 'acme.test', roleTitle: encode('Data Engineer'), gmailThreadId: 'bulk-original', isArchived: false, updatedAt: new Date('2026-11-01'), status: 'APPLIED' },
    { id: 'foreign', userId: 'other', companyName: encode('Acme'), companyDomain: 'acme.test', roleTitle: encode('Designer'), gmailThreadId: 'foreign-original', isArchived: true, updatedAt: dismissed.updatedAt, status: 'APPLIED' }
  ];
  const matches = (row: Row, where: Where) => (!where.userId || row.userId === where.userId)
    && (where.isArchived === undefined || row.isArchived === where.isArchived)
    && (where.gmailThreadId === undefined || row.gmailThreadId === where.gmailThreadId)
    && (where.id === undefined || (typeof where.id === 'string' ? row.id === where.id : where.id.in.includes(row.id)));
  let creations = 0;
  let archivedReads = 0;
  const application = {
    findFirst: async ({ where }: { where: Where }) => rows.find(row => matches(row, where)) || null,
    findMany: async ({ where }: { where: Where }) => { assert.equal(where.userId, 'owner'); if (where.isArchived === true) archivedReads++; return rows.filter(row => matches(row, where)); },
    update: async ({ where, data }: { where: { id: string }; data: { isArchived: boolean } }) => {
      const row = rows.find(row => row.id === where.id); assert.ok(row); row.isArchived = data.isArchived; row.updatedAt = dismissed.updatedAt; return row;
    },
    updateMany: async ({ where }: { where: Where }) => {
      const selected = rows.filter(row => matches(row, where)); for (const row of selected) { row.isArchived = true; row.updatedAt = dismissed.updatedAt; } return { count: selected.length };
    },
    create: async ({ data }: { data: Omit<Row, 'id' | 'updatedAt' | 'isArchived'> }) => {
      creations++; const row: Row = { ...data, id: `created-${creations}`, updatedAt: new Date(), isArchived: false }; rows.push(row); return row;
    }
  };
  const transaction = { application, $queryRaw: async () => [{ id: 'owner' }], timelineEvent: { findUnique: async () => null } };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: { application, $transaction: async (fn: (value: typeof transaction) => Promise<unknown>) => fn(transaction) } }],
    ['../config/env.js', { env: {} }],
    ['./crypto.service.js', { cryptoService: { encrypt: encode, safeDecrypt: (value: string) => value?.replace(/^vault:/, '') } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier), previous = require.cache[id], replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  for (const specifier of ['./gmail.service.js', '../modules/applications/applications.service.js']) {
    const id = require.resolve(specifier), previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const { GmailService } = require('./gmail.service.js') as typeof import('./gmail.service.js');
  const { ApplicationsService } = require('../modules/applications/applications.service.js') as typeof import('../modules/applications/applications.service.js');
  const gmail = new GmailService(), applications = new ApplicationsService();
  const user = { id: 'owner', email: 'me@example.test', preferences: {} };
  const message = (id: string, role: string, date = '2026-11-19T12:00:00Z'): ExtractedEmailMetadata => ({
    messageId: id, threadId: id, from: 'jobs@naukri.com', to: user.email,
    subject: `Application for ${role} at Acme has been received`, snippet: '', date: new Date(date),
    labels: [], automated: true, bulk: false, companyName: 'Acme', isLikelyJobApplication: true
  });
  // Simulate a sync snapshot read before the user archives the applications.
  const staleArchivedThreads = new Set<string>();
  assert.deepEqual(await applications.archiveApplication(user.id, 'single'), { archived: true, id: 'single' });
  assert.equal((await gmail.processGmailMessage(user, message('different-thread', 'Software Engineer'), [], staleArchivedThreads)).created, false);
  assert.deepEqual(await applications.batchArchiveApplications(user.id, ['bulk', 'foreign']), { count: 1 });
  assert.equal((await gmail.processGmailMessage(user, message('bulk-different-thread', 'Data Engineer'), [], staleArchivedThreads)).created, false);
  assert.equal(creations, 0); assert.equal(archivedReads, 2);
  assert.equal(rows[0].companyName, encode('Acme'));
  assert.equal((await gmail.processGmailMessage(user, message('new-role', 'Designer'), [], staleArchivedThreads)).created, true);
  assert.equal((await gmail.processGmailMessage(user, message('reapply', 'Software Engineer', '2026-11-21'), [], staleArchivedThreads)).created, true);
  // The optional push-worker entry point has no preloaded application or archive snapshots.
  assert.equal((await gmail.processGmailMessage(user, message('worker-replay', 'Data Engineer'))).created, false);
  assert.equal(creations, 2);
  const confirmation = await gmail.processGmailMessage(user, {
    ...message('agoda-confirmation', 'Software Engineer Intern'), from: 'careers@agoda.test',
    subject: 'Thank you for applying to Agoda',
    snippet: 'Your application for the Software Engineer Intern position has been received. Only shortlisted candidates will be contacted for an interview.'
  }, [], staleArchivedThreads);
  assert.equal(confirmation.created, true);
  assert.equal(rows.at(-1)?.status, 'APPLIED');
  assert.equal(rows.at(-1)?.companyName, encode('Agoda'));
});
