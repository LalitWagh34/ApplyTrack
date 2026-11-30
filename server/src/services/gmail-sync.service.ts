import { randomBytes } from 'node:crypto';
import { prisma } from '@applytrack/database';
import { gmailService } from './gmail.service.js';
import { redisCache } from './redis-cache.service.js';

export class GmailSyncError extends Error {
  constructor(message: string, public readonly statusCode: number) { super(message); }
}
interface SyncState {
  gmailLastSyncAt: Date | null;
  gmailAutoSyncAttemptAt: Date | null;
  gmailSyncLeaseUntil: Date | null;
  linked: boolean;
}
export interface GmailSyncResult {
  syncedCount: number;
  message: string;
  completedAt: string | null;
  nextAutoSyncAt: string | null;
  skipped: boolean;
  partial?: boolean;
  hasMore?: boolean;
  failedCount?: number;
  scannedCount?: number;
  needsReview?: boolean;
  unmatchedCount?: number;
  reason?: 'cooldown' | 'busy';
}
function nextAutoSyncAt(state: SyncState): string | null {
  const last = Math.max(state.gmailLastSyncAt?.getTime() || 0, state.gmailAutoSyncAttemptAt?.getTime() || 0);
  return last ? new Date(last + 15 * 60_000).toISOString() : null;
}

export async function syncGmailForUser(userId: string, trigger: 'manual' | 'auto'): Promise<GmailSyncResult> {
  const token = randomBytes(24).toString('hex');
  // One conditional UPDATE is the cross-tab/cross-instance gate. Automatic
  // failures also cool down; manual sync can bypass this 15-minute gate.
  const claimed = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "User" SET "gmailSyncLeaseToken" = ${token},
      "gmailSyncLeaseUntil" = CURRENT_TIMESTAMP + INTERVAL '15 minutes',
      "gmailAutoSyncAttemptAt" = CASE WHEN ${trigger} = 'auto' THEN CURRENT_TIMESTAMP ELSE "gmailAutoSyncAttemptAt" END
    WHERE "id" = ${userId} AND "isArchived" = false AND "encryptedGoogleToken" IS NOT NULL
      AND ("gmailSyncLeaseUntil" IS NULL OR "gmailSyncLeaseUntil" <= CURRENT_TIMESTAMP)
      AND (${trigger} = 'manual' OR (
        ("gmailLastSyncAt" IS NULL OR "gmailLastSyncAt" <= CURRENT_TIMESTAMP - INTERVAL '15 minutes')
        AND ("gmailAutoSyncAttemptAt" IS NULL OR "gmailAutoSyncAttemptAt" <= CURRENT_TIMESTAMP - INTERVAL '15 minutes')))
    RETURNING "id"`;
  if (!claimed.length) {
    const states = await prisma.$queryRaw<SyncState[]>`
      SELECT "gmailLastSyncAt", "gmailAutoSyncAttemptAt", "gmailSyncLeaseUntil",
        ("encryptedGoogleToken" IS NOT NULL) AS "linked"
      FROM "User" WHERE "id" = ${userId} AND "isArchived" = false`;
    const state = states[0];
    if (!state?.linked) throw new GmailSyncError('Connect Gmail before syncing.', 400);
    const busy = Boolean(state.gmailSyncLeaseUntil && state.gmailSyncLeaseUntil.getTime() > Date.now());
    return { syncedCount: 0, skipped: true, reason: busy ? 'busy' : 'cooldown',
      message: busy ? 'Gmail sync is already running.' : 'Gmail was checked recently.',
      completedAt: state.gmailLastSyncAt?.toISOString() || null, nextAutoSyncAt: nextAutoSyncAt(state) };
  }
  const releaseLease = () => prisma.$executeRaw`
    UPDATE "User" SET "gmailSyncLeaseToken" = NULL, "gmailSyncLeaseUntil" = NULL
    WHERE "id" = ${userId} AND "gmailSyncLeaseToken" = ${token}`;
  const lockKey = `lock:sync:${userId}`;
  let redisLockAcquired = false;
  try {
    redisLockAcquired = await redisCache.acquireLock(lockKey, 60, token);
    if (!redisLockAcquired) throw new GmailSyncError('Sync is running or on cooldown. Please wait 60 seconds.', 429);
    const result = await gmailService.syncMailbox(userId, token);
    if (result.partial || result.hasMore) {
      const released = await prisma.$executeRaw`UPDATE "User" SET "gmailSyncLeaseToken" = NULL, "gmailSyncLeaseUntil" = NULL, "gmailAutoSyncAttemptAt" = CURRENT_TIMESTAMP WHERE "id" = ${userId} AND "gmailSyncLeaseToken" = ${token}`;
      if (!released) throw new GmailSyncError('Sync ownership expired. Refresh and try again.', 409);
      return { ...result, skipped: false, completedAt: null, nextAutoSyncAt: new Date(Date.now() + 15 * 60_000).toISOString() };
    }
    const finished = await prisma.$queryRaw<Array<{ gmailLastSyncAt: Date }>>`
      UPDATE "User" SET "gmailLastSyncAt" = CURRENT_TIMESTAMP,
        "gmailSyncLeaseToken" = NULL, "gmailSyncLeaseUntil" = NULL
      WHERE "id" = ${userId} AND "gmailSyncLeaseToken" = ${token}
      RETURNING "gmailLastSyncAt"`;
    if (!finished.length) throw new GmailSyncError('Sync ownership expired. Refresh the application list and try again.', 409);
    const completedAt = finished[0].gmailLastSyncAt;
    return { ...result, skipped: false, completedAt: completedAt.toISOString(),
      nextAutoSyncAt: new Date(completedAt.getTime() + 15 * 60_000).toISOString() };
  } catch (error) {
    await releaseLease().catch(() => {});
    throw error;
  } finally { if (redisLockAcquired) await redisCache.releaseLock(lockKey, token); }
}
