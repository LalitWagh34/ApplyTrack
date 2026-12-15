import type { Prisma } from '@applytrack/database';
import { emailAddress } from './gmail-rules.js';

export function isOutboundGmail(meta: { from: string; labels: string[] }, accountEmail: string): boolean {
  return meta.labels.includes('SENT') || Boolean(accountEmail && emailAddress(meta.from) === accountEmail.toLowerCase());
}

export async function gmailThreadOwner(transaction: Prisma.TransactionClient, userId: string, threadId: string) {
  const linked = await transaction.applicationEmailThread.findUnique({ where: { userId_threadId: { userId, threadId } }, select: { applicationId: true } });
  if (linked) {
    const application = await transaction.application.findFirst({ where: { id: linked.applicationId, userId }, select: { id: true, isArchived: true } });
    return { ...(application || { id: linked.applicationId, isArchived: true }), registered: true };
  }
  const legacy = await transaction.application.findFirst({ where: { userId, gmailThreadId: threadId }, select: { id: true, isArchived: true } });
  return legacy ? { ...legacy, registered: false } : null;
}

/** Call inside the same owner-checked transaction as the email event. A unique
 * claim cannot move a conversation away from another or archived application. */
export async function linkGmailThread(transaction: Prisma.TransactionClient, userId: string, applicationId: string, threadId: string): Promise<boolean> {
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(threadId)) return false;
  const owner = await gmailThreadOwner(transaction, userId, threadId);
  if (owner && (owner.id !== applicationId || owner.isArchived)) return false;
  if (owner?.registered) return true;
  await transaction.applicationEmailThread.createMany({ data: [{ userId, applicationId, threadId }], skipDuplicates: true });
  const claimed = await transaction.applicationEmailThread.findUnique({ where: { userId_threadId: { userId, threadId } }, select: { applicationId: true } });
  return claimed?.applicationId === applicationId;
}
