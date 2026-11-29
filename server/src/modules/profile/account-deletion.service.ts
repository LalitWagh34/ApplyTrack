import { randomBytes } from 'node:crypto';
import { prisma } from '@applytrack/database';
import type Redis from 'ioredis';
import { clearAccountRedis, revokeAccountProviders } from '../../services/account-cleanup.service.js';

export class AccountDeletionError extends Error {
  constructor(message: string, public readonly statusCode: number) { super(message); }
}

/** User-approved exception: hard deletion exists only behind fresh reauthentication and confirmation. */
export async function deleteConfirmedAccount(userId: string, redis: Redis) {
  const token = `delete:${randomBytes(24).toString('hex')}`;
  const marked = await prisma.user.updateMany({ where: { id: userId, OR: [
    { gmailSyncLeaseUntil: null }, { gmailSyncLeaseUntil: { lte: new Date() } }
  ] }, data: { isArchived: true, deletionRequestedAt: new Date(), gmailSyncLeaseToken: token,
    gmailSyncLeaseUntil: new Date(Date.now() + 300_000) } });
  if (!marked.count) throw new AccountDeletionError('A sync or deletion is running. Wait for it to finish, then verify again.', 409);
  try {
    const account = await prisma.user.findUnique({ where: { id: userId }, select: {
      id: true, email: true, encryptedGoogleToken: true, encryptedGithubToken: true, googleWatchExpiry: true
    } });
    if (!account) throw new AccountDeletionError('Account no longer exists.', 404);
    await clearAccountRedis(redis, account.id, account.email);
    const providerCleanupIncomplete = await revokeAccountProviders(account);
    await prisma.$transaction(async transaction => {
      const locked = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "User" WHERE "id" = ${userId} AND "gmailSyncLeaseToken" = ${token} FOR UPDATE`;
      if (!locked.length) throw new AccountDeletionError('Deletion ownership changed. Please verify again.', 409);
      // Lock parent rows before child deletes so concurrent requests cannot add
      // new timeline/log records between cleanup and parent removal.
      await transaction.$queryRaw`SELECT "id" FROM "Application" WHERE "userId" = ${userId} FOR UPDATE`;
      await transaction.savedJob.deleteMany({ where: { userId } });
      await transaction.followUpLog.deleteMany({ where: { application: { userId } } });
      await transaction.timelineEvent.deleteMany({ where: { application: { userId } } });
      await transaction.application.deleteMany({ where: { userId } });
      await transaction.followUpSetting.deleteMany({ where: { userId } });
      await transaction.pushSubscription.deleteMany({ where: { userId } });
      await transaction.aiUsageCounter.deleteMany({ where: { scope: `user:${userId}` } });
      await transaction.user.delete({ where: { id: userId } });
    }, { timeout: 15_000 });
    return { deleted: true, providerCleanupIncomplete };
  } catch (error) {
    await prisma.user.updateMany({ where: { id: userId, gmailSyncLeaseToken: token },
      data: { gmailSyncLeaseToken: null, gmailSyncLeaseUntil: null } }).catch(() => {});
    // Keep the deletion marker: do not reopen a partially cleaned account.
    throw error;
  }
}
