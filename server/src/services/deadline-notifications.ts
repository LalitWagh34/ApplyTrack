import { createHash, randomUUID } from 'node:crypto';
import { prisma } from '@applytrack/database';
import { notificationsService } from '../modules/notifications/notifications.service.js';
import { cryptoService } from './crypto.service.js';
import { deadlineAlertWindows, savedJobReminderTime } from './deadline-time.js';

export async function sendDeadlineNotifications(now = new Date()) {
  let sent = 0;
  let failed = 0;
  let cursor: string | undefined;
  do {
    const devices = await prisma.pushSubscription.findMany({
      where: { user: { isArchived: false, deletionRequestedAt: null } },
      select: { id: true, userId: true, endpoint: true, keys: true, timeZone: true },
      orderBy: { id: 'asc' }, take: 100, ...(cursor && { cursor: { id: cursor }, skip: 1 })
    });
    if (!devices.length) break;
    for (const device of devices) {
      if (!device.keys || typeof device.keys !== 'object' || 'disabled' in device.keys) continue;
      const applications = await prisma.application.findMany({
        where: {
          userId: device.userId, isArchived: false,
          status: { in: ['OA_TEST', 'INTERVIEW'] },
          assessmentSubmittedAt: null, interviewCompletedAt: null,
          stageDueDate: { gt: now, lte: new Date(now.getTime() + 86_400_000) }
        },
        select: { id: true, companyName: true, roleTitle: true, stageDueDate: true, status: true }
      });
      const savedJobs = device.timeZone ? await prisma.savedJob.findMany({
        where: {
          userId: device.userId, isArchived: false, appliedAt: null,
          deadline: { gte: new Date(now.getTime() - 3 * 86_400_000), lte: new Date(now.getTime() + 3 * 86_400_000) }
        },
        select: { id: true, companyName: true, roleTitle: true, deadline: true }
      }) : [];
      const candidates = [
        ...applications.map(item => ({ ...item, kind: 'application' as const, sourceDeadline: item.stageDueDate!, deadline: item.stageDueDate!, warningAt: new Date(item.stageDueDate!.getTime() - 86_400_000) })),
        ...savedJobs.flatMap(item => {
          const deadline = item.deadline && savedJobReminderTime(item.deadline, device.timeZone!);
          const warningAt = item.deadline && savedJobReminderTime(new Date(item.deadline.getTime() - 86_400_000), device.timeZone!);
          return deadline && warningAt ? [{ ...item, sourceDeadline: item.deadline!, deadline, warningAt, kind: 'saved' as const }] : [];
        })
      ];
      for (const item of candidates) {
        for (const window of deadlineAlertWindows(item.deadline, now, item.kind === 'saved', item.warningAt)) {
          const id = createHash('sha256').update(JSON.stringify([device.userId, device.endpoint, item.kind, item.id, item.deadline.toISOString(), window])).digest('hex');
          const token = randomUUID();
          await prisma.deadlineDelivery.createMany({ data: [{ id }], skipDuplicates: true });
          const claimed = await prisma.deadlineDelivery.updateMany({
            where: { id, sentAt: null, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
            data: { leaseUntil: new Date(now.getTime() + 300_000), leaseToken: token }
          });
          if (!claimed.count) continue;
          try {
            // Recheck immediately before dispatch in case the application changed during the scan.
            const eligible = item.kind === 'saved'
              ? await prisma.savedJob.findFirst({ where: { id: item.id, userId: device.userId, isArchived: false, appliedAt: null, deadline: item.sourceDeadline }, select: { id: true } })
              : await prisma.application.findFirst({ where: { id: item.id, userId: device.userId, isArchived: false, status: item.status, assessmentSubmittedAt: null, interviewCompletedAt: null, stageDueDate: item.deadline }, select: { id: true } });
            if (!eligible) continue;
            const company = cryptoService.safeDecrypt(item.companyName) || 'Your application';
            const role = cryptoService.safeDecrypt(item.roleTitle) || 'Job opportunity';
            const label = item.kind === 'saved' ? 'Apply-by deadline' : item.status === 'INTERVIEW' ? 'Interview' : 'Assessment deadline';
            const timing = item.kind === 'saved' ? 'is on ' + item.deadline.toLocaleDateString('en-US', { timeZone: device.timeZone! })
              : 'is within 24 hours';
            const result = await notificationsService.sendPushToUser(device.userId, {
              title: label + ' · ' + company,
              body: role + ' — ' + label.toLowerCase() + ' ' + timing + '.',
              url: item.kind === 'saved' ? '/?view=saved' : '/?view=board',
              tag: 'deadline-' + id
            }, device.endpoint);
            if (result.sent) {
              await prisma.deadlineDelivery.updateMany({ where: { id, leaseToken: token }, data: { sentAt: new Date() } });
              sent++;
            } else if (result.failed) failed++;
          } catch {
            failed++;
          } finally {
            await prisma.deadlineDelivery.updateMany({ where: { id, leaseToken: token }, data: { leaseUntil: null, leaseToken: null } });
          }
        }
      }
    }
    cursor = devices.at(-1)!.id;
    if (devices.length < 100) break;
  } while (cursor);
  return { sent, failed };
}
