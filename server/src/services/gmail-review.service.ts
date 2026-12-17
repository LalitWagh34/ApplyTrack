import { prisma, Prisma } from '@applytrack/database';
import { z } from 'zod';
import { gmailService, type ExtractedEmailMetadata, GmailRetrievalError } from './gmail.service.js';
import { gmailDecisionText } from './gmail-content.js';
import { retrievalState, pruneGmailReview, gmailRetrievalSchema, GMAIL_REVIEW_RETENTION_MS } from './gmail-retrieval-state.js';
import { cryptoService } from './crypto.service.js';
import { withGmailDbSlot, createGmailDatabaseLimiter } from './gmail-db.service.js';
import { gmailEventId, explicitApplicationRole, roleConflictsWithEmail, emailAddress, nonRecruitmentContent, applicationAcknowledgement } from './gmail-rules.js';
import { isOutboundGmail, gmailThreadOwner, linkGmailThread } from './gmail-threads.js';
import { wasGmailApplicationDismissed } from './gmail-dismissal.js';
import { nextFollowUpDate } from './followup-cadence.js';
import { matchOpportunityApplications } from './application-identity.js';

const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
const confirmedStageSchema = z.enum(['APPLIED', 'OA_TEST', 'INTERVIEW', 'OFFER', 'REJECTED']).optional();
export const gmailReviewActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('ignore') }).strict(),
  z.object({ action: z.literal('link'), applicationId: z.string().uuid(), confirmedStage: confirmedStageSchema }).strict(),
  z.object({ action: z.literal('create'), companyName: z.string().trim().min(1).max(200), roleTitle: z.string().trim().min(1).max(200),
    appliedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value, 'Enter a valid applied date.'), confirmedStage: confirmedStageSchema, separateApplicationConfirmed: z.boolean().optional() }).strict()
]);
type ReviewAction = z.infer<typeof gmailReviewActionSchema>;
const withReviewReadSlot = createGmailDatabaseLimiter(2);
const budgets = new Map<string, { until: number; used: number }>();
function checkBudget(userId: string) {
  const now = Date.now();
  for (const [id, budget] of budgets) if (budget.until <= now) budgets.delete(id);
  const budget = budgets.get(userId) || { until: now + 60_000, used: 0 };
  if (budget.used >= 25 || !budgets.has(userId) && budgets.size >= 1000) throw new GmailReviewError('Please wait a minute before reviewing more emails.', 429);
  budget.used++; budgets.set(userId, budget);
}
export interface GmailReviewItem {
  direction?: 'sent' | 'received'; threadId?: string;
  id: string; subject: string; from: string; snippet: string; receivedAt: string | null; expiresAt: string;
  detectedStage: string | null; companyName: string; roleTitle: string;
  suggestedApplicationId: string | null; error: string | null;
  recovery?: boolean;
  reason?: 'status' | 'possible_duplicate' | 'unknown_company';
}
export class GmailReviewError extends Error { constructor(message: string, public readonly statusCode = 400) { super(message); } }

function suggestedIdentity(meta: ExtractedEmailMetadata, accountEmail: string) {
  if (isOutboundGmail(meta, accountEmail)) return { companyName: gmailService.inferCompanyFromRecipient(meta.to, meta.subject).companyName, roleTitle: explicitApplicationRole(meta.subject, meta.snippet) || '' };
  const parsed = gmailService.parsePortalApplication(meta.from, meta.to, meta.subject, meta.snippet);
  let companyName = parsed.companyName;
  const domain = emailAddress(meta.from).split('@')[1] || '';
  const platforms = /(?:^|\.)(?:gmail\.com|yahoo\.com|outlook\.com|hotmail\.com|greenhouse\.io|lever\.co|workday\.com|myworkdayjobs\.com|myworkday\.com|ashbyhq\.com|smartrecruiters\.com|naukri\.com|linkedin\.com|indeed\.com)$/i;
  if (!companyName && domain && !platforms.test(domain)) {
    const brand = domain.split('.').slice(-2)[0] || '';
    if (brand.length > 2 && !['com', 'net', 'org'].includes(brand)) companyName = brand.replace(/[-_]/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
  }
  let roleTitle = ['Role not specified', 'Role via LinkedIn'].includes(parsed.roleTitle) ? '' : parsed.roleTitle;
  if (!roleTitle) {
    roleTitle = explicitApplicationRole(meta.subject, meta.snippet) || '';
    if (companyName && roleTitle.toLowerCase().startsWith(companyName.toLowerCase() + ' ')) roleTitle = roleTitle.slice(companyName.length + 1);
  }
  return { companyName, roleTitle };
}

async function activeUser(userId: string) {
  const user = await withGmailDbSlot(() => prisma.user.findFirst({ where: { id: userId, isArchived: false, deletionRequestedAt: null }, select: { id: true, email: true, preferences: true, encryptedGoogleToken: true } }));
  if (!user) throw new GmailReviewError('This account is unavailable.', 404);
  return user;
}

export class GmailReviewService {
  async list(userId: string, offset: number) {
    if (!Number.isInteger(offset) || offset < 0 || offset > 500) throw new GmailReviewError('Invalid review page.');
    const user = await activeUser(userId);
    checkBudget(userId);
    const raw = retrievalState(user.preferences);
    if (!raw) return { items: [], total: 0, offset, hasMore: false };
    const state = pruneGmailReview(raw);
    const ids = (state.unmatchedIds || []).slice(offset, offset + 10);
    if (ids.length && !user.encryptedGoogleToken) throw new GmailReviewError('Reconnect Gmail in Settings to read these emails.', 401);
    const apps = await withGmailDbSlot(() => prisma.application.findMany({ where: { userId, isArchived: false }, select: { id: true, companyName: true, companyDomain: true, roleTitle: true, status: true, gmailThreadId: true, jobUrl: true, appliedDate: true, emailThreads: { select: { threadId: true } } } }));
    const prepared = apps.map(app => ({ ...app, gmailThreadIds: app.emailThreads?.map(link => link.threadId) || [], decryptedCompanyName: cryptoService.safeDecrypt(app.companyName) || app.companyName }));
    const fetched = ids.length ? await withReviewReadSlot(() => gmailService.fetchReviewMetadata(userId, ids)) : [];
    const items: GmailReviewItem[] = [];
    const noise: string[] = [];
    for (const { id, meta, error } of fetched) {
      if (meta && nonRecruitmentContent(meta.subject, meta.snippet)) { noise.push(id); continue; }
      const outbound = Boolean(meta && isOutboundGmail(meta, user.email));
      const parsed = meta ? suggestedIdentity(meta, user.email) : null;
      const recovering = state.reviewResolutions?.find(item => item.id === id && item.needsStatusReview);
      const reason = state.unmatchedReasons?.[id] || 'status';
      const possible = meta && parsed && reason === 'possible_duplicate' ? matchOpportunityApplications(prepared.map(app => ({ ...app, companyName: app.decryptedCompanyName, roleTitle: cryptoService.safeDecrypt(app.roleTitle) || app.roleTitle, jobUrl: cryptoService.safeDecrypt(app.jobUrl) })), { companyName: parsed.companyName, roleTitle: parsed.roleTitle, appliedDate: meta.date }) : [];
      const suggested = recovering ? prepared.find(app => app.id === recovering.applicationId) || null : possible.length === 1 ? prepared.find(app => app.id === possible[0].id) || null : meta ? await gmailService.findMatchingApplication(userId, meta, prepared) : null;
      items.push({ id, subject: meta?.subject.slice(0, 500) || 'Email unavailable', from: meta?.from.slice(0, 300) || '', snippet: meta?.snippet.slice(0, 1000) || '',
        ...(meta && { direction: outbound ? 'sent' as const : 'received' as const, threadId: meta.threadId }),
        receivedAt: meta?.date.toISOString() || null, expiresAt: new Date(Date.parse(state.unmatchedSeenAt![id]) + GMAIL_REVIEW_RETENTION_MS).toISOString(),
        detectedStage: meta ? outbound || reason === 'unknown_company' ? 'APPLIED' : gmailService.classifyEmailStage(meta.subject, gmailDecisionText(meta)) || (reason === 'possible_duplicate' ? 'APPLIED' : null) : null,
        companyName: reason === 'unknown_company' ? '' : recovering && suggested ? suggested.decryptedCompanyName : parsed?.companyName || suggested?.decryptedCompanyName || '',
        roleTitle: recovering && suggested ? cryptoService.safeDecrypt(suggested.roleTitle) || suggested.roleTitle : parsed?.roleTitle || (suggested ? cryptoService.safeDecrypt(suggested.roleTitle) || suggested.roleTitle : ''), suggestedApplicationId: suggested?.id || null, recovery: Boolean(recovering), reason, error });
    }
    const total = noise.length ? await this.discardNoise(userId, noise) : state.unmatchedIds?.length || 0;
    return { items, total, offset, hasMore: offset + items.length < total };
  }

  private async discardNoise(userId: string, ids: string[]): Promise<number> {
    return withGmailDbSlot(() => prisma.$transaction(async transaction => {
      const owners = await transaction.$queryRaw<Array<{ id: string; gmailSyncLeaseUntil: Date | null }>>`SELECT "id", "gmailSyncLeaseUntil" FROM "User" WHERE "id" = ${userId} AND "isArchived" = false AND "deletionRequestedAt" IS NULL FOR UPDATE`;
      if (!owners.length) throw new GmailReviewError('This account is unavailable.', 404);
      if (owners[0].gmailSyncLeaseUntil && owners[0].gmailSyncLeaseUntil.getTime() > Date.now()) throw new GmailReviewError('Gmail sync is running. Refresh review once it finishes.', 409);
      const user = await transaction.user.findUnique({ where: { id: userId }, select: { preferences: true } });
      const state = retrievalState(user?.preferences); if (!state) return 0;
      const excluded = new Set(ids);
      state.unmatchedIds = state.unmatchedIds?.filter(id => !excluded.has(id));
      state.unmatchedRetryIds = state.unmatchedRetryIds?.filter(id => !excluded.has(id));
      state.deferredIds = state.deferredIds?.filter(id => !excluded.has(id));
      if (state.pending) state.pending.ids = state.pending.ids.filter(id => !excluded.has(id));
      const cleaned = pruneGmailReview(state); gmailRetrievalSchema.parse(cleaned);
      await transaction.$executeRaw`UPDATE "User" SET "preferences" = jsonb_set(COALESCE("preferences", '{}'::jsonb), '{gmailRetrieval}', ${JSON.stringify(cleaned)}::jsonb, true) WHERE "id" = ${userId}`;
      return cleaned.unmatchedIds?.length || 0;
    }));
  }

  async resolve(userId: string, messageId: string, input: unknown) {
    if (!idSchema.safeParse(messageId).success) throw new GmailReviewError('Invalid email identifier.');
    const parsed = gmailReviewActionSchema.safeParse(input);
    if (!parsed.success) throw new GmailReviewError('Check the selected application, company, role and applied date.');
    const action = parsed.data;
    const user = await activeUser(userId);
    const stored = retrievalState(user.preferences);
    const before = stored ? pruneGmailReview(stored) : null;
    const prior = before?.reviewResolutions?.find(item => item.id === messageId);
    if (prior && !prior.needsStatusReview) return { resolved: true, applicationId: prior.applicationId || null, stageApplied: false, message: 'This email was already reviewed.' };
    if (prior?.needsStatusReview && action.action !== 'ignore' && (action.action !== 'link' || action.applicationId !== prior.applicationId)) throw new GmailReviewError('This email already created or linked an application. Confirm the status of that existing card instead of creating another.', 409);
    if (!before || !pruneGmailReview(before).unmatchedIds?.includes(messageId)) throw new GmailReviewError('This email is no longer pending review. Refresh the review list.', 409);
    if (before.unmatchedReasons?.[messageId] === 'possible_duplicate' && action.action === 'create' && !action.separateApplicationConfirmed) throw new GmailReviewError('Link the matching card or explicitly confirm this is a separate application.', 409);
    checkBudget(userId);
    let meta: ExtractedEmailMetadata | null = null;
    if (action.action !== 'ignore') {
      if (!user.encryptedGoogleToken) throw new GmailReviewError('Reconnect Gmail in Settings to read this email.', 401);
      const fetched = (await withReviewReadSlot(() => gmailService.fetchReviewMetadata(userId, [messageId])))[0];
      if (!fetched?.meta) throw new GmailReviewError(fetched?.error || 'Unable to read this email from Gmail.', 502);
      meta = fetched.meta;
      if (meta.bulk || meta.labels.some(label => label === 'SPAM' || label === 'TRASH')) throw new GmailReviewError('This message cannot be imported. You can ignore it.');
      if (nonRecruitmentContent(meta.subject, meta.snippet)) throw new GmailReviewError('This email describes a contest or promotional course, not an application update. Ignore it or refresh review.');
      if (isOutboundGmail(meta, user.email)) {
        if (action.confirmedStage && action.confirmedStage !== 'APPLIED') throw new GmailReviewError('A sent email records an outbound message; it cannot establish an employer decision.');
      } else if (!action.confirmedStage && !gmailService.classifyEmailStage(meta.subject, gmailDecisionText(meta))) throw new GmailReviewError('The email does not show a clear decision. Confirm its status after reading the email in Gmail.');
    }
    return withGmailDbSlot(() => prisma.$transaction(async transaction => {
      const owners = await transaction.$queryRaw<Array<{ id: string; gmailSyncLeaseUntil: Date | null }>>`SELECT "id", "gmailSyncLeaseUntil" FROM "User" WHERE "id" = ${userId} AND "isArchived" = false AND "deletionRequestedAt" IS NULL FOR UPDATE`;
      if (!owners.length) throw new GmailReviewError('This account is unavailable.', 404);
      if (owners[0].gmailSyncLeaseUntil && owners[0].gmailSyncLeaseUntil.getTime() > Date.now()) throw new GmailReviewError('Gmail sync is running. Review this email once it finishes.', 409);
      const current = await transaction.user.findUnique({ where: { id: userId }, select: { preferences: true } });
      const raw = retrievalState(current?.preferences);
      if (!raw) throw new GmailReviewError('This email is no longer pending review.', 409);
      const state = pruneGmailReview(raw);
      const repeated = state.reviewResolutions?.find(item => item.id === messageId);
      if (repeated && !repeated.needsStatusReview) return { resolved: true, applicationId: repeated.applicationId || null, stageApplied: false, message: 'This email was already reviewed.' };
      if (repeated?.needsStatusReview && action.action !== 'ignore' && (action.action !== 'link' || action.applicationId !== repeated.applicationId)) throw new GmailReviewError('Confirm the status of the previously linked application instead of creating another.', 409);
      if (!state.unmatchedIds?.includes(messageId)) throw new GmailReviewError('This email is no longer pending review.', 409);
      if (state.unmatchedReasons?.[messageId] === 'possible_duplicate' && action.action === 'create' && !action.separateApplicationConfirmed) throw new GmailReviewError('Confirm this is a separate application before creating another card.', 409);
      if (!repeated && (state.reviewResolutions?.length || 0) >= 1000) throw new GmailReviewError('The recent review limit has been reached. Please try later.', 409);
      const result = await this.applyAction(transaction, userId, messageId, action, meta, current?.preferences, user.email);
      state.reviewResolutions = [...(state.reviewResolutions || []).filter(item => item.id !== messageId), { id: messageId, at: new Date().toISOString(), action: action.action, statusRecoveryChecked: true, needsStatusReview: false, ...(result.applicationId ? { applicationId: result.applicationId } : {}) }];
      const cleaned = pruneGmailReview(state);
      gmailRetrievalSchema.parse(cleaned);
      await transaction.$executeRaw`UPDATE "User" SET "preferences" = jsonb_set(COALESCE("preferences", '{}'::jsonb), '{gmailRetrieval}', ${JSON.stringify(cleaned)}::jsonb, true) WHERE "id" = ${userId}`;
      return { resolved: true, ...result, message: action.action === 'ignore' ? 'Email ignored.' : result.stageApplied ? 'Application saved and its status updated.' : 'Email linked. The application status was preserved; no older stage was applied.' };
    }));
  }

  private async applyAction(transaction: Prisma.TransactionClient, userId: string, messageId: string, action: ReviewAction, meta: ExtractedEmailMetadata | null, preferences: unknown, accountEmail: string) {
    if (action.action === 'ignore') return { applicationId: null, stageApplied: false };
    if (!meta) throw new GmailRetrievalError('Unable to read this email.', 502);
    const outbound = isOutboundGmail(meta, accountEmail);
    const stage = outbound ? 'APPLIED' : action.confirmedStage || gmailService.classifyEmailStage(meta.subject, gmailDecisionText(meta));
    const acknowledgement = !outbound && applicationAcknowledgement(meta.subject, gmailDecisionText(meta)) && (!stage || stage === 'APPLIED');
    let applicationId: string;
    if (action.action === 'link') {
      const locked = await transaction.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Application" WHERE "id" = ${action.applicationId} AND "userId" = ${userId} AND "isArchived" = false FOR UPDATE`;
      if (!locked.length) throw new GmailReviewError('Choose an active application from your account.', 404);
      const owned = await transaction.application.findFirst({ where: { id: action.applicationId, userId, isArchived: false }, select: { id: true, appliedDate: true, companyName: true, roleTitle: true, gmailThreadId: true, lastOutboundDate: true } });
      if (!owned) throw new GmailReviewError('Choose an active application from your account.', 404);
      const confirmationTolerance = stage === 'APPLIED' ? 86_400_000 : 0;
      if (owned.appliedDate.getTime() > meta.date.getTime() + confirmationTolerance) throw new GmailReviewError('This email predates the selected application. Choose the original application instead.');
      if (roleConflictsWithEmail(cryptoService.safeDecrypt(owned.roleTitle) || owned.roleTitle, cryptoService.safeDecrypt(owned.companyName) || owned.companyName, explicitApplicationRole(meta.subject, meta.snippet))) throw new GmailReviewError('This email names a different role. Choose its matching application.');
      // Claiming the thread below checks both legacy and additional ownership.
      const existingEvent = await transaction.timelineEvent.findUnique({ where: { id: gmailEventId(userId, messageId) }, select: { applicationId: true } });
      if (existingEvent && existingEvent.applicationId !== owned.id) throw new GmailReviewError('This email has already been applied to another application.', 409);
      if (!await linkGmailThread(transaction, userId, owned.id, meta.threadId)) throw new GmailReviewError('This conversation already belongs to another application.', 409);
      await transaction.application.update({ where: { id: owned.id, userId, isArchived: false }, data: {
        ...(!owned.gmailThreadId && { gmailThreadId: meta.threadId }), version: { increment: 1 },
        ...(outbound && (!owned.lastOutboundDate || meta.date > owned.lastOutboundDate) && { lastOutboundDate: meta.date })
      } });
      if (!existingEvent && (outbound || acknowledgement)) await transaction.timelineEvent.create({ data: { id: gmailEventId(userId, messageId), applicationId: owned.id,
        eventType: outbound ? 'EMAIL_SENT' : 'APPLICATION_ACKNOWLEDGED', description: cryptoService.encrypt(outbound ? 'Application email linked after user review' : 'Application confirmation linked after user review'),
        createdAt: meta.date, metadata: { source: 'gmail-review', linkedExisting: true, direction: outbound ? 'sent' : 'received' } } });
      applicationId = owned.id;
    } else {
      if (roleConflictsWithEmail(action.roleTitle, action.companyName, explicitApplicationRole(meta.subject, meta.snippet))) throw new GmailReviewError('This email names a different role. Confirm its original role before creating the application.');
      const appliedDate = new Date(action.appliedDate);
      if (appliedDate > meta.date || appliedDate > new Date()) throw new GmailReviewError('The applied date must be on or before the status email.');
      const existing = await gmailThreadOwner(transaction, userId, meta.threadId);
      if (existing) throw new GmailReviewError('This thread already belongs to an application. Link it instead; archived applications remain protected.', 409);
      const candidates = await transaction.application.findMany({ where: { userId }, select: { companyName: true, companyDomain: true, roleTitle: true, updatedAt: true, isArchived: true } });
      for (const candidate of candidates) {
        const companyName = cryptoService.safeDecrypt(candidate.companyName) || candidate.companyName;
        const roleTitle = cryptoService.safeDecrypt(candidate.roleTitle) || candidate.roleTitle;
        if (candidate.isArchived && wasGmailApplicationDismissed({ companyName: action.companyName, companyDomain: null, roleTitle: action.roleTitle, date: meta.date, text: `${meta.subject} ${meta.snippet}` }, { ...candidate, companyName, roleTitle })) throw new GmailReviewError('This application was dismissed. It will not be recreated from an older email.', 409);
        if (!action.separateApplicationConfirmed && !candidate.isArchived && companyName.trim().toLowerCase() === action.companyName.toLowerCase() && roleTitle.trim().toLowerCase() === action.roleTitle.toLowerCase()) throw new GmailReviewError('A matching application already exists. Link this email to it instead.', 409);
      }
      const created = await transaction.application.create({ data: { userId, companyName: cryptoService.encrypt(action.companyName), roleTitle: cryptoService.encrypt(action.roleTitle), appliedDate,
        status: 'APPLIED', priority: 'MEDIUM', gmailThreadId: meta.threadId, ...(outbound && { lastOutboundDate: meta.date }), nextFollowUpDate: nextFollowUpDate(outbound ? meta.date : appliedDate, preferences), notes: cryptoService.encrypt('Created from a Gmail email after user review.'),
        timeline: { create: { id: gmailEventId(userId, outbound || acknowledgement ? messageId : `review-create:${messageId}`), eventType: outbound ? 'EMAIL_SENT' : acknowledgement ? 'APPLICATION_ACKNOWLEDGED' : 'CREATED', description: cryptoService.encrypt(outbound ? 'Application sent via Gmail after user review' : 'Application created from a reviewed Gmail email'), metadata: { source: 'gmail-review', direction: outbound ? 'sent' : 'received' }, ...(outbound || acknowledgement ? { createdAt: meta.date } : {}) } }
      }, select: { id: true } });
      applicationId = created.id;
      if (!await linkGmailThread(transaction, userId, applicationId, meta.threadId)) throw new GmailReviewError('This conversation already belongs to another application.', 409);
    }
    const applied = !outbound && !acknowledgement ? await gmailService.applyReviewedStatus(transaction, userId, applicationId, meta, action.confirmedStage) : null;
    return { applicationId, stageApplied: Boolean(applied?.stageChanged) };
  }
}
export const gmailReviewService = new GmailReviewService();
