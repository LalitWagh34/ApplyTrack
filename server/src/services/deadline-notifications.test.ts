import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import Fastify from 'fastify';
import { deadlineAlertWindows, savedJobReminderTime } from './deadline-time.js';

test('Saved Jobs alerts use 9 AM in the device timezone including daylight saving transitions', () => {
  const date = (day: string) => new Date(day + 'T00:00:00Z');
  assert.equal(savedJobReminderTime(date('2026-12-14'), 'Asia/Kolkata')?.toISOString(), '2026-12-14T03:30:00.000Z');
  assert.equal(savedJobReminderTime(date('2026-03-08'), 'America/New_York')?.toISOString(), '2026-03-08T13:00:00.000Z');
  assert.equal(savedJobReminderTime(date('2026-11-01'), 'America/New_York')?.toISOString(), '2026-11-01T14:00:00.000Z');
  const springDeadline = savedJobReminderTime(date('2026-03-08'), 'America/New_York')!;
  const springWarning = savedJobReminderTime(date('2026-03-07'), 'America/New_York')!;
  assert.equal(springWarning.toISOString(), '2026-03-07T14:00:00.000Z');
  assert.deepEqual(deadlineAlertWindows(springDeadline, new Date('2026-03-07T13:30:00Z'), true, springWarning), []);
  assert.deepEqual(deadlineAlertWindows(springDeadline, springWarning, true, springWarning), ['before']);
  assert.equal(savedJobReminderTime(date('2026-12-14'), 'Invalid/Zone'), null);
  const deadline = new Date('2026-12-14T03:30:00Z');
  assert.deepEqual(deadlineAlertWindows(deadline, new Date('2026-12-13T03:30:00Z'), true), ['before']);
  assert.deepEqual(deadlineAlertWindows(deadline, deadline, true), ['due']);
  assert.deepEqual(deadlineAlertWindows(deadline, new Date('2026-12-15T03:30:00Z'), true), []);
  assert.deepEqual(deadlineAlertWindows(deadline, deadline, false), []);
});

test('scheduler endpoint rejects missing configuration and invalid secrets without scanning mail or deadlines', async t => {
  const config = { DEADLINE_CRON_SECRET: 'test-scheduler-secret-with-32-characters', VAPID_PUBLIC_KEY: 'fixture', VAPID_PRIVATE_KEY: 'fixture' };
  let scans = 0;
  const stubs: Array<[string, unknown]> = [
    ['../config/env.js', { env: config }],
    ['./deadline-notifications.js', { sendDeadlineNotifications: async () => { scans++; return { sent: 0, failed: 0 }; } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier), previous = require.cache[id], replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => previous ? require.cache[id] = previous : Reflect.deleteProperty(require.cache, id));
  }
  const routeId = require.resolve('../modules/notifications/deadline.routes.js'), previous = require.cache[routeId];
  Reflect.deleteProperty(require.cache, routeId);
  t.after(() => previous ? require.cache[routeId] = previous : Reflect.deleteProperty(require.cache, routeId));
  const { deadlineRoutes } = require('../modules/notifications/deadline.routes.js') as typeof import('../modules/notifications/deadline.routes.js');
  const app = Fastify();
  t.after(() => app.close());
  await app.register(deadlineRoutes);
  assert.equal((await app.inject({ method: 'POST', url: '/run' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/run', headers: { authorization: 'Bearer invalid' } })).statusCode, 401);
  assert.equal(scans, 0);
  const headers = { authorization: 'Bearer ' + config.DEADLINE_CRON_SECRET };
  assert.equal((await app.inject({ method: 'POST', url: '/run', headers })).statusCode, 200);
  assert.equal(scans, 1);
  config.VAPID_PRIVATE_KEY = '';
  assert.equal((await app.inject({ method: 'POST', url: '/run', headers })).statusCode, 503);
  assert.equal(scans, 1);
});

test('deadline dispatch deduplicates concurrent scans, retries failures, separates devices and rechecks archived/completed items', async t => {
  interface Receipt { sentAt: Date | null; leaseUntil: Date | null; leaseToken: string | null }
  const receipts = new Map<string, Receipt>();
  let fail = true;
  let eligible = true;
  let enabled = true;
  const sends: string[] = [];
  const now = new Date('2026-12-13T03:30:00Z');
  const device = { id: 'device-a', userId: 'owner', endpoint: 'https://fcm.googleapis.com/wp/a', keys: { p256dh: 'fixture', auth: 'fixture' }, timeZone: 'Asia/Kolkata' };
  const devices = [device, { ...device, id: 'device-b', endpoint: 'https://fcm.googleapis.com/wp/b' }];
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: {
      pushSubscription: { findMany: async () => devices },
      application: {
        findMany: async (args: { where: { assessmentSubmittedAt: null; interviewCompletedAt: null } }) => {
          assert.equal(args.where.assessmentSubmittedAt, null);
          assert.equal(args.where.interviewCompletedAt, null);
          return [{ id: 'assessment', companyName: 'Acme', roleTitle: 'Engineer', status: 'OA_TEST', stageDueDate: new Date(now.getTime() + 86_400_000) }];
        },
        findFirst: async () => eligible ? { id: 'assessment' } : null
      },
      savedJob: {
        findMany: async (args: { where: { appliedAt: null; isArchived: false } }) => {
          assert.equal(args.where.appliedAt, null);
          assert.equal(args.where.isArchived, false);
          return [{ id: 'saved', companyName: 'Acme', roleTitle: 'Engineer', deadline: new Date('2026-12-14T00:00:00Z') }];
        },
        findFirst: async () => eligible ? { id: 'saved' } : null
      },
      deadlineDelivery: {
        createMany: async ({ data }: { data: Array<{ id: string }> }) => {
          for (const { id } of data) if (!receipts.has(id)) receipts.set(id, { sentAt: null, leaseUntil: null, leaseToken: null });
        },
        updateMany: async ({ where, data }: {
          where: { id: string; leaseToken?: string; sentAt?: null };
          data: Partial<Receipt>
        }) => {
          const row = receipts.get(where.id)!;
          if (where.leaseToken !== undefined && row.leaseToken !== where.leaseToken) return { count: 0 };
          if (where.sentAt === null && (row.sentAt || row.leaseUntil && row.leaseUntil >= now)) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        }
      }
    } }],
    ['../modules/notifications/notifications.service.js', { notificationsService: {
      sendPushToUser: async (_user: string, payload: { tag: string; url: string }, endpoint: string) => {
        if (!enabled) return { sent: 0, failed: 0 };
        if (fail) return { sent: 0, failed: 1 };
        assert.ok(payload.url.startsWith('/?view='));
        sends.push(endpoint + payload.tag);
        return { sent: 1, failed: 0 };
      }
    } }],
    ['./crypto.service.js', { cryptoService: { safeDecrypt: (value: string) => value } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier), previous = require.cache[id], replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => previous ? require.cache[id] = previous : Reflect.deleteProperty(require.cache, id));
  }
  const id = require.resolve('./deadline-notifications.js'), previous = require.cache[id];
  Reflect.deleteProperty(require.cache, id);
  t.after(() => previous ? require.cache[id] = previous : Reflect.deleteProperty(require.cache, id));
  const { sendDeadlineNotifications } = require('./deadline-notifications.js') as typeof import('./deadline-notifications.js');
  assert.equal((await sendDeadlineNotifications(now)).failed, 4);
  assert.equal([...receipts.values()].some(row => row.sentAt), false);
  fail = false;
  await Promise.all([sendDeadlineNotifications(now), sendDeadlineNotifications(now)]);
  assert.equal(sends.length, 4);
  assert.equal(new Set(sends).size, 4);
  await sendDeadlineNotifications(now);
  assert.equal(sends.length, 4);
  eligible = false;
  await sendDeadlineNotifications(new Date('2026-12-14T03:30:00Z'));
  assert.equal(sends.length, 4);
  eligible = true; enabled = false;
  await sendDeadlineNotifications(new Date('2026-12-14T03:30:00Z'));
  assert.equal(sends.length, 4);
  enabled = true;
  await sendDeadlineNotifications(new Date('2026-12-14T03:30:00Z'));
  assert.equal(sends.length, 6);
});
