/**
 * Follow-Up Radar BullMQ Cron Worker
 * Daily recurring worker that identifies dormant threads (4/8/14 days without reply),
 * triggers notifications, and tracks candidates.
 */
import { Worker } from 'bullmq';
import { prisma, ApplicationStatus } from '@applytrack/database';
import { QUEUE_NAMES, queueConnection, followUpQueue } from '../config/bullmq.js';
import { startQueueWorker } from './worker-lifecycle.js';
import { env } from '../config/env.js';

export function initFollowUpCronWorker(): { close: () => Promise<void> } {
  return startQueueWorker(followUpQueue, createFollowUpCronWorker, 12 * 60 * 60 * 1000, error => {
    console.error('[Follow-Up Radar] Maintenance worker error:', error);
  });
}

function createFollowUpCronWorker(): Worker {
  const worker = new Worker(
    QUEUE_NAMES.FOLLOW_UP,
    async () => {
      const now = new Date();

      // 1. Find all pending applications across all active users where follow-up date has arrived
      const pendingFollowUps = await prisma.application.findMany({
        where: {
          isArchived: false,
          hasReply: false,
          assessmentSubmittedAt: null,
          interviewCompletedAt: null,
          nextFollowUpDate: { lte: now },
          status: {
            notIn: [ApplicationStatus.OFFER, ApplicationStatus.REJECTED, ApplicationStatus.GHOSTED]
          }
        },
        select: {
          id: true,
          userId: true,
          companyName: true,
          roleTitle: true,
          followUpCount: true,
          nextFollowUpDate: true
        }
      });

      console.log(`[Follow-Up Radar] Found ${pendingFollowUps.length} applications needing follow-up.`);

      const { sendDeadlineNotifications } = await import('../services/deadline-notifications.js');
      const delivery = env.DEADLINE_CRON_SECRET ? await sendDeadlineNotifications(now) : { sent: 0, failed: 0 };

      return {
        scannedFollowUps: pendingFollowUps.length,
        ...delivery
      };
    },
    {
      connection: queueConnection,
      concurrency: 1
    }
  );

  worker.on('error', error => console.error('[Follow-Up Radar] Worker error:', error));
  return worker;
}

export default initFollowUpCronWorker;
