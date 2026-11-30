import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

test('manual sync, watch updates and ingest share database slots while profiles can proceed', async t => {
  const user = {
    id: 'account-a', email: 'a@example.test', encryptedGoogleToken: 'encrypted-fixture',
    googleHistoryId: '100', googleWatchExpiry: null, googleId: 'google-fixture',
    githubId: null, fullName: 'Test User', avatarUrl: null, preferences: {}, createdAt: new Date()
  };
  let activeGmail = 0;
  let maximumGmail = 0;
  let profileReads = 0;
  let failNext = false;
  async function databaseQuery<T>(operation: () => Promise<T>, profile = false): Promise<T> {
    if (profile) profileReads++;
    else { activeGmail++; maximumGmail = Math.max(maximumGmail, activeGmail); }
    try {
      await setImmediate();
      if (failNext && !profile) {
        failNext = false;
        throw new Error('Temporary database failure');
      }
      return await operation();
    } finally {
      if (!profile) activeGmail--;
    }
  }

  type IngestProcessor = (job: { data: { emailAddress: string; historyId: string } }) => Promise<unknown>;
  let ingest: IngestProcessor | undefined;
  class FakeWorker {
    constructor(_name: string, processor: IngestProcessor) { ingest = processor; }
    on() { return this; }
  }
  type Transaction = { user: { update: () => Promise<typeof user>; updateMany: () => Promise<{ count: number }> } };
  const transaction: Transaction = {
    user: { update: async () => user, updateMany: async () => ({ count: 1 }) }
  };
  const gmail = {
    users: {
      getProfile: async () => ({ data: { historyId: '100' } }),
      messages: { list: async () => ({ data: { messages: [] } }) },
      history: { list: async () => ({ data: { history: [], historyId: '200' } }) },
      watch: async () => ({ data: { historyId: '200', expiration: String(Date.now() + 86_400_000) } })
    }
  };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', {
      prisma: {
        application: { findMany: async () => databaseQuery(async () => []) },
        $executeRaw: async () => databaseQuery(async () => 1),
        user: {
          findUnique: async (args: { select?: { createdAt?: boolean } }) => databaseQuery(async () => user, args.select?.createdAt === true),
          updateMany: async () => databaseQuery(async () => ({ count: 1 }))
        },
        $transaction: async (operation: (client: Transaction) => Promise<unknown>) => databaseQuery(() => operation(transaction))
      },
      ApplicationStatus: {}, PriorityLevel: {}
    }],
    ['googleapis', { google: { auth: { OAuth2: class { setCredentials() {} } }, gmail: () => gmail } }],
    ['../config/env.js', { env: { GOOGLE_PUBSUB_TOPIC: 'test-topic' } }],
    ['./crypto.service.js', { cryptoService: { decrypt: () => 'fixture', safeDecrypt: (value: unknown) => value } }],
    ['bullmq', { Worker: FakeWorker }],
    ['../config/bullmq.js', { QUEUE_NAMES: { GMAIL_INGEST: 'test-ingest' }, queueConnection: {} }]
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
  for (const specifier of ['./gmail.service.js', '../queues/email-ingest.worker.js', '../modules/auth/auth.service.js']) {
    const id = require.resolve(specifier);
    const previous = require.cache[id];
    Reflect.deleteProperty(require.cache, id);
    t.after(() => {
      if (previous) require.cache[id] = previous;
      else Reflect.deleteProperty(require.cache, id);
    });
  }
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const { gmailService } = require('./gmail.service.js') as typeof import('./gmail.service.js');
  const { createEmailIngestWorker } = require('../queues/email-ingest.worker.js') as typeof import('../queues/email-ingest.worker.js');
  const { authService } = require('../modules/auth/auth.service.js') as typeof import('../modules/auth/auth.service.js');
  createEmailIngestWorker();
  assert.ok(ingest);
  const processJob = ingest;
  const job = { data: { emailAddress: user.email, historyId: '200' } };
  const background = Promise.all([
    ...Array.from({ length: 8 }, () => gmailService.syncMailbox(user.id)),
    ...Array.from({ length: 5 }, () => processJob(job)),
    ...Array.from({ length: 3 }, () => gmailService.setupWatch(user.id))
  ]);
  assert.equal((await authService.getUserProfile(user.id))?.id, user.id);
  await background;
  assert.equal(profileReads, 1);
  assert.equal(maximumGmail, 2);
  assert.equal(activeGmail, 0);

  failNext = true;
  await assert.rejects(gmailService.syncMailbox(user.id), /Temporary database failure/);
  assert.equal((await gmailService.syncMailbox(user.id)).syncedCount, 0);
  await processJob(job);
  assert.equal(activeGmail, 0);
  assert.equal(maximumGmail, 2);
});
