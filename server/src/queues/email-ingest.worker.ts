/**
 * Email Ingest BullMQ Worker
 * Processes background mailbox updates, identifies outgoing job applications,
 * auto-tracks candidates, and marks inbound replies to cancel follow-up timers.
 */
import { Worker, Job } from 'bullmq';
import { prisma } from '@applytrack/database';
import { QUEUE_NAMES, queueConnection, gmailIngestQueue } from '../config/bullmq.js';
import { startQueueWorker } from './worker-lifecycle.js';
import { gmailService } from '../services/gmail.service.js';
import { shouldAdvanceHistoryCursor } from '../services/gmail-consistency.utils.js';
import { withGmailDbSlot } from '../services/gmail-db.service.js';
import { hasGmailReadAccess } from '../services/gmail-content.js';

interface EmailIngestJobPayload {
  emailAddress: string;
  historyId: string;
}

interface MessageChangeSet {
  sentMessageIds: string[];
  inboxMessageIds: string[];
}

export function initEmailIngestWorker(): ReturnType<typeof startQueueWorker> {
  return startQueueWorker(gmailIngestQueue, createEmailIngestWorker, 5 * 60 * 1000,
    error => console.error('[BullMQ] Ingest lifecycle error:', error));
}

export function createEmailIngestWorker(): Worker {
  const worker = new Worker<EmailIngestJobPayload>(
    QUEUE_NAMES.GMAIL_INGEST,
    async (job: Job<EmailIngestJobPayload>) => {
      const { emailAddress, historyId } = job.data;

      // 1. Find user by email
      const user = await withGmailDbSlot(() => prisma.user.findUnique({
        where: { email: emailAddress, isArchived: false },
        select: {
          id: true,
          email: true,
          googleHistoryId: true,
          encryptedGoogleToken: true,
          preferences: true
        }
      }));

      if (!user || !user.encryptedGoogleToken) {
        return { status: 'user_skipped_no_google' };
      }
      if (!hasGmailReadAccess(user.preferences)) return { status: 'user_needs_gmail_reconnect' };

      const startHistoryId = user.googleHistoryId || historyId;

      let newTrackedCount = 0;
      let replyDetectedCount = 0;

      const processChanges = async (changes: MessageChangeSet): Promise<void> => {
        const ids = [...new Set([...changes.sentMessageIds, ...changes.inboxMessageIds])];
        for (let offset = 0; offset < ids.length; offset += 6) {
          const messages = await Promise.all(ids.slice(offset, offset + 6).map(async id => {
            const meta = await gmailService.fetchMessageMetadata(user.id, id);
            return meta ? gmailService.enrichMessageForClassification(user.id, user.email, meta) : null;
          }));
          messages.sort((left, right) => (left?.date.getTime() || 0) - (right?.date.getTime() || 0));
          for (const meta of messages) {
            if (!meta) continue;
            const outcome = await gmailService.processGmailMessage(user, meta);
            if (outcome.created) newTrackedCount++;
            if (outcome.updated) replyDetectedCount++;
          }
        }
      };

      // Read and process a delta first. A cursor is never advanced before all
      // relevant messages have completed successfully.
      const history = await gmailService.fetchHistoryChanges(user.id, startHistoryId);
      let latestHistoryId: string;

      if (history.status === 'expired') {
        // The initial snapshot covers retained mailbox messages. Reading history
        // from its captured cursor afterwards covers messages arriving while the
        // snapshot is enumerated and processed.
        const snapshot = await gmailService.fetchMailboxSnapshot(user.id);
        await processChanges(snapshot);

        const catchUp = await gmailService.fetchHistoryChanges(user.id, snapshot.historyId);
        if (catchUp.status === 'expired') {
          throw new Error('Gmail history expired again during mailbox recovery.');
        }

        await processChanges(catchUp);
        latestHistoryId = catchUp.latestHistoryId;
      } else {
        await processChanges(history);
        latestHistoryId = history.latestHistoryId;
      }

      // Equivalent per-user serialization: only the job that read the current
      // cursor may move it. Overlapping/out-of-order jobs cannot skip history.
      if (shouldAdvanceHistoryCursor({
        storedHistoryId: user.googleHistoryId,
        startHistoryId,
        nextHistoryId: latestHistoryId
      })) {
        await withGmailDbSlot(() => prisma.user.updateMany({
          where: { id: user.id, googleHistoryId: user.googleHistoryId },
          data: { googleHistoryId: latestHistoryId }
        }));
      }

      return {
        processed: true,
        newTrackedCount,
        replyDetectedCount
      };
    },
    {
      connection: queueConnection,
      drainDelay: 60,
      concurrency: 5
    }
  );

  worker.on('failed', (job, err) => {
    console.error('[BullMQ] Ingest job failed:', { jobId: job?.id, errorType: err.name });
  });
  worker.on('error', error => console.error('[BullMQ] Ingest worker error:', error));

  return worker;
}

export default initEmailIngestWorker;
