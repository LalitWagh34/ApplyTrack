import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma } from '@applytrack/database';
import { isOutboundGmail, gmailThreadOwner, linkGmailThread } from './gmail-threads.js';
import { gmailThreadStore } from '../test-utils/gmail-thread-store.js';

test('direction uses the sent label for aliases and the authenticated account identity', () => {
  assert.equal(isOutboundGmail({ from: 'Alias <alias@example.test>', labels: ['SENT'] }, 'owner@example.test'), true);
  assert.equal(isOutboundGmail({ from: 'Owner <OWNER@example.test>', labels: [] }, 'owner@example.test'), true);
  assert.equal(isOutboundGmail({ from: 'recruiter@example.test', labels: ['INBOX'] }, 'owner@example.test'), false);
  assert.equal(isOutboundGmail({ from: '', labels: [] }, ''), false);
});

test('thread claims are owner-scoped, preserve primary and archived ownership, and are idempotent under competing claims', async () => {
  const store = gmailThreadStore();
  const rows = [
    { id: 'one', userId: 'a', gmailThreadId: 'primary', isArchived: false },
    { id: 'two', userId: 'a', gmailThreadId: null, isArchived: false },
    { id: 'archived', userId: 'a', gmailThreadId: 'dismissed', isArchived: true },
    { id: 'foreign', userId: 'b', gmailThreadId: null, isArchived: false }
  ];
  const transaction = { ...store, application: { findFirst: async ({ where }: { where: { userId: string; id?: string; gmailThreadId?: string } }) =>
    rows.find(row => row.userId === where.userId && (where.id ? row.id === where.id : row.gmailThreadId === where.gmailThreadId)) || null
  } } as unknown as Prisma.TransactionClient;
  assert.equal(await linkGmailThread(transaction, 'a', 'one', 'primary'), true);
  assert.equal(await linkGmailThread(transaction, 'a', 'one', 'extra'), true);
  assert.equal(await linkGmailThread(transaction, 'a', 'one', 'extra'), true);
  assert.equal(await linkGmailThread(transaction, 'a', 'two', 'extra'), false);
  assert.equal(await linkGmailThread(transaction, 'a', 'two', 'primary'), false);
  assert.equal(await linkGmailThread(transaction, 'a', 'two', 'dismissed'), false);
  assert.equal(await linkGmailThread(transaction, 'b', 'foreign', 'extra'), true);
  assert.equal((await gmailThreadOwner(transaction, 'a', 'extra'))?.id, 'one');
  assert.equal((await gmailThreadOwner(transaction, 'b', 'extra'))?.id, 'foreign');
  const results = await Promise.all([linkGmailThread(transaction, 'a', 'one', 'race'), linkGmailThread(transaction, 'a', 'two', 'race')]);
  assert.equal(results.filter(Boolean).length, 1);
  rows[0].isArchived = true;
  assert.equal(await linkGmailThread(transaction, 'a', 'two', 'extra'), false);
  assert.equal((await gmailThreadOwner(transaction, 'a', 'extra'))?.isArchived, true);
  assert.equal(await linkGmailThread(transaction, 'a', 'two', '../../unsafe'), false);
});
