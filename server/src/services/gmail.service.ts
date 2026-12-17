/**
 * Gmail Service
 * Wraps Google Gmail API for users.watch registration, history inspection, and privacy-first metadata parsing
 * Read-only Gmail access; relevant message text is processed only in memory.
 */
import { google, gmail_v1 } from 'googleapis';
import { createHash } from 'node:crypto';
import { nextFollowUpDate } from './followup-cadence.js';
import { prisma, Prisma, ApplicationStatus } from '@applytrack/database';
import { gmailEventId, emailAddress, applicationAcknowledgement, transactionalEmail, emailStage, recruitmentMessage, roleMentioned, explicitApplicationRole, roleConflictsWithEmail, nonRecruitmentContent, currentReplySnippet } from './gmail-rules.js';
import { retrievalState, gmailRetrievalSchema, GmailRetrievalState, pruneGmailReview, queueLegacyGmailReviews } from './gmail-retrieval-state.js';
import { classifyGmailFailure, gmailFailure, gmailStageDiagnostic, type GmailStageOutcome, type GmailFailure, type GmailFailureCategory } from './gmail-diagnostics.js';
import { env } from '../config/env.js';
import { cryptoService } from './crypto.service.js';
import { shouldInitializeGoogleHistoryCursor } from './gmail-watch.utils.js';
import { isGmailHistoryExpired, isUniqueConstraintViolation } from './gmail-consistency.utils.js';
import { withGmailDbSlot } from './gmail-db.service.js';
import { wasGmailApplicationDismissed } from './gmail-dismissal.js';
import { matchOpportunityApplications, jobPostingUrl } from './application-identity.js';
import { gmailDeadline } from './gmail-deadline.js';
import { isOutboundGmail, gmailThreadOwner, linkGmailThread } from './gmail-threads.js';
import { gmailMessageText, gmailDecisionText, hasGmailReadAccess, GMAIL_CONTENT_VERSION } from './gmail-content.js';
export interface GmailMessageOutcome { created: boolean; updated: boolean; unmatchedStage?: boolean; linked?: boolean; stageChanged?: boolean; reviewReason?: 'possible_duplicate' | 'unknown_company'; applicationId?: string }
export interface GmailSyncChange { applicationId: string; companyName: string; roleTitle: string; status: ApplicationStatus; kind: 'created' | 'status' | 'linked' | 'reply' }
export interface MailboxSyncResult { syncedCount: number; scannedCount: number; failedCount: number; partial: boolean; hasMore: boolean; needsReview: boolean; unmatchedCount: number; failures: GmailFailure[]; message: string; createdCount?: number; statusChangedCount?: number; linkedCount?: number; replyCount?: number; skippedCount?: number; changes?: GmailSyncChange[] }
export class GmailRetrievalError extends Error { constructor(message: string, public readonly statusCode: number) { super(message); } }
function isGmailAuthorizationError(error: unknown): boolean {
  if (error instanceof GmailRetrievalError && error.statusCode === 401) return true;
  if (!error || typeof error !== 'object') return false;
  const value = error as { code?: unknown; message?: unknown };
  return value.code === 401 || typeof value.message === 'string' && /invalid_grant|invalid credentials|insufficient.*permission|insufficient.*scope|access.*not.*configured/i.test(value.message);
}
function rethrowGmailError(error: unknown): never {
  if (isGmailAuthorizationError(error)) throw new GmailRetrievalError('Gmail permission expired. Reconnect Gmail and try again.', 401);
  throw error;
}

export interface ExtractedEmailMetadata {
  messageId: string;
  threadId: string;
  subject: string;
  from: string;
  to: string;
  date: Date;
  companyName: string;
  companyDomain?: string;
  isLikelyJobApplication: boolean;
  snippet: string;
  /** Transient classification input. Never persist or return this field to the client. */
  classificationText?: string;
  labels: string[];
  automated: boolean;
  bulk: boolean;
}

export interface PreparedApplication {
  gmailThreadIds?: string[];
  id: string;
  companyName: string;
  companyDomain: string | null;
  roleTitle: string;
  status: ApplicationStatus;
  gmailThreadId: string | null;
  decryptedCompanyName: string;
}

export interface GmailHistoryChanges {
  status: 'available';
  sentMessageIds: string[];
  inboxMessageIds: string[];
  latestHistoryId: string;
}

export interface GmailHistoryExpired {
  status: 'expired';
}

export type GmailHistoryFetchResult = GmailHistoryChanges | GmailHistoryExpired;

export interface GmailMailboxSnapshot {
  sentMessageIds: string[];
  inboxMessageIds: string[];
  historyId: string;
}

export class GmailService {
  /**
   * Initializes authenticated Gmail API client for a specific user using encrypted refresh token
   */
  private async getAuthenticatedGmailClient(userId: string): Promise<gmail_v1.Gmail> {
    const user = await withGmailDbSlot(() => prisma.user.findUnique({
      where: { id: userId, isArchived: false },
      select: { encryptedGoogleToken: true }
    }));

    if (!user || !user.encryptedGoogleToken) {
      throw new Error(`User ${userId} does not have an active Google connection.`);
    }

    const refreshToken = cryptoService.decrypt(user.encryptedGoogleToken);

    const oauth2Client = new google.auth.OAuth2(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      env.GOOGLE_REDIRECT_URI
    );

    oauth2Client.setCredentials({ refresh_token: refreshToken });

    return google.gmail({ version: 'v1', auth: oauth2Client });
  }

  /**
   * Registers Gmail users.watch() subscription with Google Cloud Pub/Sub
   */
  public async setupWatch(userId: string): Promise<{ historyId: string; expiration: Date }> {
    if (!env.GOOGLE_PUBSUB_TOPIC) {
      throw new Error('GOOGLE_PUBSUB_TOPIC is not configured in environment variables');
    }

    const gmail = await this.getAuthenticatedGmailClient(userId);

    const res = await gmail.users.watch({
      userId: 'me',
      requestBody: {
        topicName: env.GOOGLE_PUBSUB_TOPIC,
        labelIds: ['SENT', 'INBOX']
      }
    });

    const historyId = String(res.data.historyId || '');
    const expiration = new Date(Number(res.data.expiration || Date.now() + 7 * 24 * 60 * 60 * 1000));
    const watchState = await withGmailDbSlot(() => prisma.user.findUnique({
      where: { id: userId },
      select: { googleHistoryId: true }
    }));

    // Refreshing a watch returns a current historyId. Do not overwrite an existing cursor,
    // otherwise mailbox deltas received while renewal runs could be skipped.
    await withGmailDbSlot(() => prisma.$transaction(async (transaction) => {
      await transaction.user.update({
        where: { id: userId },
        data: { googleWatchExpiry: expiration }
      });

      if (shouldInitializeGoogleHistoryCursor(historyId, watchState?.googleHistoryId ?? null)) {
        await transaction.user.updateMany({
          where: {
            id: userId,
            googleHistoryId: null
          },
          data: { googleHistoryId: historyId }
        });
      }
    }));

    return { historyId, expiration };
  }

  /**
   * Cancels users.watch() push notifications
   */
  public async stopWatch(userId: string): Promise<void> {
    const gmail = await this.getAuthenticatedGmailClient(userId);
    await gmail.users.stop({ userId: 'me' });

    await withGmailDbSlot(() => prisma.user.update({
      where: { id: userId },
      data: { googleWatchExpiry: null }
    }));
  }

  /**
   * Fetches history changes between user's last processed historyId and current historyId
   */
  public async fetchHistoryChanges(userId: string, startHistoryId: string): Promise<GmailHistoryFetchResult> {
    const gmail = await this.getAuthenticatedGmailClient(userId);

    try {
      const sentMessageIds = new Set<string>();
      const inboxMessageIds = new Set<string>();
      let pageToken: string | undefined;
      let latestHistoryId = startHistoryId;

      do {
        const res = await gmail.users.history.list({
          userId: 'me',
          startHistoryId,
          historyTypes: ['messageAdded'],
          pageToken
        });

        for (const record of res.data.history || []) {
          if (record.messagesAdded) {
            for (const item of record.messagesAdded) {
              if (item.message && item.message.id) {
                const labels = item.message.labelIds || [];
                if (labels.includes('SENT')) {
                  sentMessageIds.add(item.message.id);
                }
                if (labels.includes('INBOX')) {
                  inboxMessageIds.add(item.message.id);
                }
              }
            }
          }
        }

        latestHistoryId = String(res.data.historyId || latestHistoryId);
        pageToken = res.data.nextPageToken || undefined;
      } while (pageToken);

      return {
        status: 'available',
        sentMessageIds: Array.from(sentMessageIds),
        inboxMessageIds: Array.from(inboxMessageIds),
        latestHistoryId
      };
    } catch (err) {
      if (isGmailHistoryExpired(err)) return { status: 'expired' };
      throw err;
    }
  }

  /**
   * Captures a mailbox snapshot after recording a history cursor. The caller
   * must later read history from this cursor before committing a new cursor,
   * so messages that arrive during reconciliation are included as well.
   */
  public async fetchMailboxSnapshot(userId: string): Promise<GmailMailboxSnapshot> {
    const gmail = await this.getAuthenticatedGmailClient(userId);
    const profile = await gmail.users.getProfile({ userId: 'me' });
    const historyId = String(profile.data.historyId || '');

    if (!historyId) {
      throw new Error('Gmail did not return a history cursor for recovery.');
    }

    const listAllMessageIds = async (labelId: 'INBOX' | 'SENT'): Promise<string[]> => {
      const messageIds = new Set<string>();
      let pageToken: string | undefined;

      do {
        const page = await gmail.users.messages.list({
          userId: 'me',
          labelIds: [labelId],
          includeSpamTrash: false,
          pageToken
        });

        for (const message of page.data.messages || []) {
          if (message.id) messageIds.add(message.id);
        }

        pageToken = page.data.nextPageToken || undefined;
      } while (pageToken);

      return Array.from(messageIds);
    };

    const [inboxMessageIds, sentMessageIds] = await Promise.all([
      listAllMessageIds('INBOX'),
      listAllMessageIds('SENT')
    ]);

    return { inboxMessageIds, sentMessageIds, historyId };
  }

  /**
   * Fetch headers first so unrelated messages never require a content fetch.
   */
  public async fetchMessageMetadata(
    userId: string,
    messageId: string,
    gmailClient?: gmail_v1.Gmail
  ): Promise<ExtractedEmailMetadata | null> {
    const gmail = gmailClient || (await this.getAuthenticatedGmailClient(userId));

    const res = await gmail.users.messages.get({
      userId: 'me',
      id: messageId,
      format: 'metadata',
      metadataHeaders: ['To', 'From', 'Subject', 'Date', 'Auto-Submitted', 'Precedence', 'List-Id']
    }, { timeout: 15_000 });

    const headers = res.data.payload?.headers || [];
    const getHeader = (name: string) => headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || '';

    const subject = getHeader('Subject');
    const to = getHeader('To');
    const from = getHeader('From');
    const dateStr = getHeader('Date');

    const threadId = res.data.threadId || messageId;
    const internal = Number(res.data.internalDate);
    const headerDate = Date.parse(dateStr);
    const timestamp = Number.isFinite(internal) && internal > 0 ? internal : headerDate;
    if (!Number.isFinite(timestamp)) throw new Error('Gmail message has no valid received date.');
    const date = new Date(timestamp);
    const snippet = res.data.snippet || '';

    // Parse recipient domain & infer company name
    const { companyName, companyDomain } = this.inferCompanyFromRecipient(to, subject);
    const isLikelyJobApplication = this.evaluateJobApplicationSignals(subject);

    return {
      messageId,
      threadId,
      subject,
      from,
      to,
      date,
      companyName,
      companyDomain,
      isLikelyJobApplication,
      snippet,
      labels: res.data.labelIds || [],
      automated: Boolean(getHeader('Auto-Submitted') && getHeader('Auto-Submitted').toLowerCase() !== 'no'),
      bulk: Boolean(getHeader('List-Id'))
    };
  }

  /**
   * Infers company name from recipient email address or subject
   */
  public async fetchReviewMetadata(userId: string, ids: string[]): Promise<Array<{ id: string; meta: ExtractedEmailMetadata | null; error: string | null }>> {
    if (ids.length > 10) throw new GmailRetrievalError('Review at most ten emails at a time.', 400);
    const gmail = await this.getAuthenticatedGmailClient(userId);
    const owner = await withGmailDbSlot(() => prisma.user.findUnique({ where: { id: userId, isArchived: false }, select: { email: true, preferences: true } }));
    if (!owner || !hasGmailReadAccess(owner.preferences)) throw new GmailRetrievalError('Reconnect Gmail to grant read-only access for application reply detection.', 401);
    const results: Array<{ id: string; meta: ExtractedEmailMetadata | null; error: string | null }> = [];
    for (let offset = 0; offset < ids.length; offset += 3) {
      results.push(...await Promise.all(ids.slice(offset, offset + 3).map(async id => {
        try {
          const meta = await this.fetchMessageMetadata(userId, id, gmail);
          return { id, meta: meta ? await this.enrichMessageForClassification(userId, owner.email, meta, undefined, gmail, true) : null, error: null };
        }
        catch (error) {
          return { id, meta: null, error: isGmailHistoryExpired(error) ? 'This email is no longer available in Gmail. You can ignore it.' : gmailFailure(classifyGmailFailure(error, 'gmail')).message };
        }
      })));
    }
    return results;
  }

  public async enrichMessageForClassification(userId: string, userEmail: string, meta: ExtractedEmailMetadata,
    applications?: PreparedApplication[], gmailClient?: gmail_v1.Gmail, reviewRequested = false): Promise<ExtractedEmailMetadata> {
    if (isOutboundGmail(meta, userEmail) || meta.bulk || meta.labels.some(label => label === 'SPAM' || label === 'TRASH')
      || transactionalEmail(meta.from, meta.subject) || nonRecruitmentContent(meta.subject, meta.snippet)) return meta;
    const eligible = reviewRequested || recruitmentMessage(meta.subject, meta.snippet)
      || Boolean(emailStage(meta.subject, meta.snippet)) || Boolean(await this.findMatchingApplication(userId, meta, applications));
    if (!eligible) return meta;
    const gmail = gmailClient || await this.getAuthenticatedGmailClient(userId);
    const result = await gmail.users.messages.get({ userId: 'me', id: meta.messageId, format: 'full', fields: 'payload' },
      { timeout: 15_000, maxContentLength: 1_048_576 }).catch(rethrowGmailError);
    return { ...meta, classificationText: currentReplySnippet(gmailMessageText(result.data.payload)) };
  }

  public inferCompanyFromRecipient(to: string, subject: string): { companyName: string; companyDomain?: string } {
    const domainMatch = emailAddress(to).split('@')[1];

    if (!domainMatch) {
      return { companyName: 'Company' };
    }

    const domain = domainMatch.toLowerCase();
    const commonWebmails = ['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com', 'aol.com'];

    if (!commonWebmails.includes(domain)) {
      // E.g., swiggy.in -> Swiggy, stripe.com -> Stripe
      const brand = domain.split('.')[0];
      const capitalized = brand.charAt(0).toUpperCase() + brand.slice(1);
      return { companyName: capitalized, companyDomain: domain };
    }

    // Require an explicit company phrase when the recipient's domain cannot identify it.
    const company = subject.match(/^(?:(?:re|fwd?):\s*)*(?:job )?(?:application|applying)\s+(?:(?:for|as)\s+.{1,160}?\s+at|to)\s+([\p{L}\p{N}][\p{L}\p{N} .&'’-]{0,99})$/iu)?.[1]?.trim();
    if (company && !/^(?:your|the|a|an)\b/i.test(company)) return { companyName: company };

    return { companyName: 'Company' };
  }

  /**
   * Deterministic heuristics to classify whether cold email is a job application
   */
  private evaluateJobApplicationSignals(subject: string): boolean {
    const title = subject.trim();
    if (/^(?:re|fw|fwd):/i.test(title)) return false;
    if (/\b(?:api (?:question|issue|error)|bug report|support (?:request|ticket)|troubleshoot|crash report|invoice|access request|permissions?)\b/i.test(title)) return false;
    return /^(?:(?:job|employment|internship)\s+)?application\s+(?:for|to|as)\b/i.test(title)
      || /^applying\s+(?:for|as)\b/i.test(title)
      || /^(?:job (?:inquiry|enquiry)|(?:resume|cv|curriculum vitae)\s+(?:for|submission))\b/i.test(title)
      || /\b(?:engineer|developer|designer|analyst|intern|sde|swe)\b.{0,60}\bapplication\s*$/i.test(title);
  }

  /**
   * Filters out transactional alerts, security emails, OTPs, newsletters, and spam
   */
  public isTransactionalOrSpam(from: string, subject: string): boolean {
    return transactionalEmail(from, subject);
  }

  /**
   * Parses job application details from major job portal confirmation emails (Indeed, Naukri, LinkedIn, Instahyre)
   */
  public parsePortalApplication(from: string, to: string, subject: string, snippet: string = ''): { companyName: string; roleTitle: string; isApplication: boolean } {
    const s = subject.trim();
    const f = from.toLowerCase();
    const snip = snippet.trim();

    // 1. Indeed Confirmation Emails
    if (f.includes('indeed') || s.toLowerCase().includes('indeed') || snip.toLowerCase().includes('indeed') || snip.toLowerCase().includes('items were sent to')) {
      // Match company from Indeed's standard confirmation phrase: "The following items were sent to <Company>."
      const sentMatch = snip.match(/The following items were sent to\s+([^\n\r.]+?)(?:\.|\s*Good luck|\s*-)/i);
      let company = sentMatch ? sentMatch[1].trim() : '';

      // If sentMatch didn't find company, check corporate suffix in snippet
      if (!company) {
        const compMatch = snip.match(/Application submitted\s+([^\n\r–-]+?)\s+([A-Za-z0-9\s._-]+?(?:Private Limited|Pvt Ltd|Limited|LLP|Solutions|Technologies|Software|Inc))\b/i);
        if (compMatch) {
          company = compMatch[2].trim();
        }
      }

      // Check role from subject: "Application submitted: React JS Web Developer" or "Indeed Application: Software Engineer"
      let role = '';
      const subjectRoleMatch = s.match(/(?:application submitted|indeed application)[:\-–]?\s*([^\n\r–-]+)/i);
      if (subjectRoleMatch && subjectRoleMatch[1].trim() && subjectRoleMatch[1].trim().toLowerCase() !== 'application submitted') {
        role = subjectRoleMatch[1].trim();
      }

      // If subject was just "Application submitted", extract role between "Application submitted" and company in snippet
      if (!role && company) {
        const firstWordCompany = company.split(' ')[0];
        const regexBetween = new RegExp(`Application submitted\\s+(.+?)\\s+${firstWordCompany}`, 'i');
        const roleMatch = snip.match(regexBetween);
        if (roleMatch && roleMatch[1].trim()) {
          role = roleMatch[1].trim();
        }
      }

      // Fallback role check
      if (!role) {
        const genericRoleMatch = snip.match(/Application submitted\s+([^\n\r–-]+?)(?:\s+–|\s+-|\s+at|\s+[A-Z][a-z]+ Software)/i);
        if (genericRoleMatch) {
          role = genericRoleMatch[1].trim();
        }
      }

      // Fallback company if not found
      if (!company) {
        const indeedMatch1 = s.match(/indeed application:\s*(.+?)\s+at\s+(.+)$/i);
        if (indeedMatch1) {
          role = indeedMatch1[1].trim();
          company = indeedMatch1[2].trim();
        }
      }

      if (company) {
        return {
          roleTitle: role || 'Role not specified',
          companyName: company,
          isApplication: true
        };
      }
    }

    // 2. Naukri.com Confirmation Emails
    if (f.includes('naukri') || s.toLowerCase().includes('naukri') || snip.toLowerCase().includes('naukri')) {
      const match1 = s.match(/applied to\s*(.+?)\s+at\s+(.+)$/i);
      if (match1) {
        return { roleTitle: match1[1].trim(), companyName: match1[2].trim(), isApplication: true };
      }
      const match2 = s.match(/application for\s*(.+?)\s+at\s+(.+?)(?:\s+has\s+been\b|[.!]|$)/i);
      if (match2) {
        return { roleTitle: match2[1].trim(), companyName: match2[2].trim(), isApplication: true };
      }
      const match3 = s.match(/(?:application confirmation for|applied for)\s*(.+?)\s+(?:with|at)\s+(.+)$/i);
      if (match3) {
        return { roleTitle: match3[1].trim(), companyName: match3[2].trim(), isApplication: true };
      }
      const snipMatch = snip.match(/applied to\s*(.+?)\s+at\s+([^\n\r.]+)/i);
      if (snipMatch) {
        return { roleTitle: snipMatch[1].trim(), companyName: snipMatch[2].trim(), isApplication: true };
      }
    }

    // 3. LinkedIn Confirmation Emails
    if (f.includes('linkedin') || s.toLowerCase().includes('linkedin') || snip.toLowerCase().includes('linkedin')) {
      const match1 = s.match(/application was sent to\s+([^.,!]+)/i);
      if (match1) {
        return { roleTitle: 'Role via LinkedIn', companyName: match1[1].trim(), isApplication: true };
      }
      const match2 = s.match(/you applied to\s+([^.,!]+)/i);
      if (match2) {
        return { roleTitle: 'Role via LinkedIn', companyName: match2[1].trim(), isApplication: true };
      }
    }

    // 4. Instahyre
    if (f.includes('instahyre') || s.toLowerCase().includes('instahyre')) {
      const match1 = s.match(/applied for\s*(.+?)\s+at\s+(.+)$/i);
      if (match1) {
        return { roleTitle: match1[1].trim(), companyName: match1[2].trim(), isApplication: true };
      }
    }

    // 5. Generic / ATS Inbound Application Confirmations (Greenhouse, Lever, Workday, Direct HR, etc.)
    const isConfirmation = /(?:thank\s+you\s+for\s+(?:your\s+)?applying|thank\s+you\s+for\s+your\s+application|thanks\s+for\s+applying|application\s+received|application\s+submitted|application\s+confirmation|received\s+your\s+application|we\s+have\s+received\s+your\s+application|your\s+application\s+has\s+been\s+received|your\s+application\s+will\s+be\s+kept\s+confidential|applied\s+to|applied\s+for)/i.test(`${s} ${snip}`);

    if (isConfirmation) {
      let company = '';
      let role = '';

      // Pattern A: Subject mentions company: "Thank you for applying to Tower Research", "Application for Software Engineer at Google"
      const subComp1 = s.match(/(?:thank you for applying to|applied to|application to|interest in)\s+([A-Za-z0-9\s&._-]+?)(?:\.|\s*!|$)/i);
      if (subComp1 && subComp1[1].trim()) {
        company = subComp1[1].trim();
      }

      const subRoleComp = s.match(/(?:application for)\s*(.+?)\s+at\s+([^.,!]+)/i);
      if (subRoleComp && subRoleComp[2].trim()) {
        role = subRoleComp[1].trim();
        company = subRoleComp[2].trim();
      }

      // Pattern B: Snippet mentions company or HR:
      // "Someone from Tower HR will be in touch"
      if (!company) {
        const hrMatch = snip.match(/(?:someone from|contact from|team from|recruiter from)\s+([A-Z0-9][A-Za-z0-9\s&._-]+?)\s+(?:HR|Team|Recruiting|Talent)\b/i);
        if (hrMatch && hrMatch[1].trim()) {
          company = hrMatch[1].trim();
        }
      }

      // "Tower HR will be in touch", "Tower Recruiting Team will be in touch"
      if (!company) {
        const teamMatch = snip.match(/([A-Z0-9][A-Za-z0-9\s&._-]+?)\s+(?:HR|Recruiting Team|Hiring Team|Talent Acquisition)\s+will be in touch/i);
        if (teamMatch && teamMatch[1].trim()) {
          company = teamMatch[1].trim();
        }
      }

      // "interest in Tower Research", "team at Tower Research"
      if (!company) {
        const interestMatch = snip.match(/(?:interest in|team at|careers at|application to)\s+([A-Z0-9][A-Za-z0-9\s&._-]+?)(?:\.|\s*!|\s*regarding|\s*for|\s+has been received|\s+will be kept)/i);
        if (interestMatch && interestMatch[1].trim()) {
          company = interestMatch[1].trim();
        }
      }

      // Pattern C: From Header display name
      // e.g. "Tower HR" <no-reply@...>, "Tower Research Capital Careers" <careers@...>
      if (!company) {
        const displayNameMatch = from.match(/^"?([^"<]+)"?\s*</);
        if (displayNameMatch && displayNameMatch[1]) {
          let name = displayNameMatch[1].trim();
          name = name.replace(/\bvia\s+(?:Greenhouse|Lever|Ashby|Workday|SmartRecruiters)\b/gi, '').trim();
          name = name.replace(/\b(HR|Careers|Talent Acquisition|Talent|Recruiting|Recruitment|Hiring Team|Team|Jobs|Notifications|No-Reply)\b/gi, '').trim();
          const clean = name.replace(/^["'\s]+|["'\s]+$/g, '');
          if (clean && clean.length >= 2 && !['Company', 'Support', 'Info', 'Admin', 'Careers', 'Recruiting'].includes(clean)) {
            company = clean;
          }
        }
      }

      // Pattern D: From Header Domain (e.g. no-reply@tower-research.com -> Tower Research)
      if (!company) {
        const emailMatch = from.match(/<([^>]+)>/) || [null, from];
        const email = emailMatch[1] ? emailMatch[1].trim() : from.trim();
        const domain = email.split('@')[1]?.toLowerCase();
        const nonCompanyDomains = [
          'gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com',
          'greenhouse.io', 'lever.co', 'workday.com', 'myworkday.com',
          'smartrecruiters.com', 'ashbyhq.com', 'jobvite.com', 'bamboohr.com'
        ];
        if (domain && !nonCompanyDomains.includes(domain)) {
          const brand = domain.split('.')[0];
          company = brand.split(/[-_]/).map((w: string) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
        }
      }

      // Extract Role if available
      if (!role) {
        const roleMatch1 = s.match(/(?:role of|position of|role:|position:)\s+([A-Za-z0-9\s/_-]+?)(?:\.|\s*at|$)/i);
        if (roleMatch1 && roleMatch1[1].trim()) {
          role = roleMatch1[1].trim();
        }
      }
      if (!role) {
        const roleMatch2 = snip.match(/(?:for the|for our)\s+([A-Za-z0-9\s/_-]+?)\s+(?:position|role)\b/i);
        if (roleMatch2 && roleMatch2[1].trim()) {
          role = roleMatch2[1].trim();
        }
      }

      if (company) {
        return {
          companyName: company,
          roleTitle: role || 'Role not specified',
          isApplication: true
        };
      }
    }

    return { companyName: '', roleTitle: '', isApplication: false };
  }

  /**
   * 3-Layer Semantic Classifier for Inbound Recruiter & Assessment Emails
   * Returns target Kanban stage based on deterministic signals
   */
  public classifyEmailStage(subject: string, snippet = ''): ApplicationStatus | null {
    return emailStage(subject, snippet);
  }

  /**
   * Finds matching tracked application using 3-layer matching:
   * Layer 1: Gmail Thread ID match
   * Layer 2: Sender domain vs companyDomain match
   * Layer 3: Third-party test platform or company name match in subject/snippet
   */
  public async findMatchingApplication(
    userId: string,
    meta: { threadId: string; from: string; subject: string; snippet: string },
    cachedApps?: PreparedApplication[]
  ): Promise<PreparedApplication | null> {
    const rows = cachedApps || (await withGmailDbSlot(() => prisma.application.findMany({
      where: { userId, isArchived: false },
      select: { id: true, companyName: true, companyDomain: true, roleTitle: true, status: true, gmailThreadId: true, emailThreads: { select: { threadId: true } } }
    }))).map(app => ({ ...app, gmailThreadIds: app.emailThreads?.map(link => link.threadId) || [], decryptedCompanyName: cryptoService.safeDecrypt(app.companyName) || app.companyName }));
    const explicitRole = explicitApplicationRole(meta.subject, gmailDecisionText(meta));
    const compatible = (app: PreparedApplication) => !roleConflictsWithEmail(cryptoService.safeDecrypt(app.roleTitle) || app.roleTitle, app.decryptedCompanyName, explicitRole);
    const exact = rows.filter(app => app.gmailThreadId === meta.threadId || app.gmailThreadIds?.includes(meta.threadId));
    if (exact.length) return exact.length === 1 && compatible(exact[0]) ? exact[0] : null;
    const domain = emailAddress(meta.from).split('@')[1] || '';
    const text = `${meta.subject} ${gmailDecisionText(meta)}`;
    const candidates = rows.filter(app => {
      if (!compatible(app)) return false;
      const ownDomain = app.companyDomain?.toLowerCase().replace(/^www\./, '');
      const firm = app.decryptedCompanyName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const normalized = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
      return Boolean(ownDomain && domain && (domain === ownDomain || domain.endsWith('.' + ownDomain)))
        || firm.length >= 3 && normalized.includes(' ' + firm + ' ');
    });
    const roles = candidates.filter(app => roleMentioned(cryptoService.safeDecrypt(app.roleTitle) || app.roleTitle, text));
    const acknowledgement = applicationAcknowledgement(meta.subject, gmailDecisionText(meta));
    if (roles.length === 1 && (!acknowledgement || !roles[0].gmailThreadId)) return roles[0];
    if (!acknowledgement && candidates.length === 1 && recruitmentMessage(meta.subject, meta.snippet)) return candidates[0];
    return null; // Ambiguous messages must never choose an arbitrary role.
  }

  /**
   * Intelligently extracts assessment deadlines or scheduled interview dates from email text
   */
  public extractDueDateFromEmail(text: string, emailDate: Date): Date | null {
    return gmailDeadline(text, emailDate);
  }


  /**
   * Processes inbound recruiter email for stage progression and reply tracking
   */
  public async processInboundStageProgression(
    userId: string, userEmail: string,
    meta: ExtractedEmailMetadata,
    cachedApps?: PreparedApplication[]
  ): Promise<{ updated: boolean; stageChanged: boolean; handled?: boolean; applicationId?: string; linked?: boolean }> {
    if (isOutboundGmail(meta, userEmail)) return { updated: false, stageChanged: false };
    const app = await this.findMatchingApplication(userId, meta, cachedApps);
    if (!app) return { updated: false, stageChanged: false };
    const detected = this.classifyEmailStage(meta.subject, gmailDecisionText(meta));
    const acknowledgement = applicationAcknowledgement(meta.subject, gmailDecisionText(meta));
    const sameThread = app.gmailThreadId === meta.threadId || Boolean(app.gmailThreadIds?.includes(meta.threadId));
    if (meta.bulk || !detected && !acknowledgement && (meta.automated || !emailAddress(meta.from) || !sameThread && !recruitmentMessage(meta.subject, meta.snippet))) {
      return { updated: false, stageChanged: false, handled: true };
    }
    const result = await withGmailDbSlot(() => prisma.$transaction(async transaction => ({ ...await this.applyReviewedStatus(transaction, userId, app.id, meta), applicationId: app.id })));
    if (result.linked) app.gmailThreadIds = [...new Set([...(app.gmailThreadIds || []), meta.threadId])];
    return result;
  }

  public async applyReviewedStatus(transaction: Prisma.TransactionClient, userId: string, applicationId: string, meta: ExtractedEmailMetadata, confirmedStage?: ApplicationStatus): Promise<{ updated: boolean; stageChanged: boolean; handled?: boolean; linked?: boolean }> {
    const classified = this.classifyEmailStage(meta.subject, gmailDecisionText(meta));
    const detected = confirmedStage || classified;
    const acknowledgement = applicationAcknowledgement(meta.subject, gmailDecisionText(meta));
      const owner = await transaction.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "id" = ${userId} AND "isArchived" = false AND "deletionRequestedAt" IS NULL FOR SHARE`;
      if (!owner.length) throw new Error('This account is unavailable.');
      const locked = await transaction.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Application" WHERE "id" = ${applicationId} AND "userId" = ${userId} AND "isArchived" = false FOR UPDATE`;
      if (!locked.length) return { updated: false, stageChanged: false, handled: true };
      const fresh = await transaction.application.findFirst({ where: { id: applicationId, userId, isArchived: false } });
      if (!fresh) return { updated: false, stageChanged: false, handled: true };
      const currentStage = fresh.status;
      const report = (outcome: GmailStageOutcome, resultingStage: ApplicationStatus = currentStage) => {
        console.info(JSON.stringify(gmailStageDiagnostic({
          previewLength: meta.snippet.trim().length, contentLength: meta.classificationText?.trim().length, detectedStage: classified, confirmedStage: confirmedStage || null,
          currentStage, resultingStage, outcome
        })));
      };
      const eventId = gmailEventId(userId, meta.messageId);
      const existingEvent = await transaction.timelineEvent.findUnique({ where: { id: eventId }, select: { id: true, applicationId: true, eventType: true, metadata: true } });
      const recoverReply = existingEvent?.applicationId === fresh.id && existingEvent.eventType === 'REPLY_RECEIVED' && Boolean(detected)
        && existingEvent.metadata && typeof existingEvent.metadata === 'object' && !Array.isArray(existingEvent.metadata)
        && existingEvent.metadata.source === 'gmail';
      if (existingEvent && !recoverReply) {
        report('duplicate'); return { updated: false, stageChanged: false, handled: true };
      }
      if (meta.date < fresh.appliedDate) {
        report('before_application'); return { updated: false, stageChanged: false, handled: true };
      }
      // General replies do not establish stage chronology. A newer manual or
      // Gmail stage change does; read its timestamp while the application is locked.
      if (detected) {
        const latestStage = await transaction.timelineEvent.findFirst({ where: { applicationId: fresh.id, eventType: { in: ['STATUS_CHANGED', 'STAGE_CONFIRMED'] } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
        if (latestStage && meta.date < latestStage.createdAt) {
          report('older_stage'); return { updated: false, stageChanged: false, handled: true };
        }
      } else if (!acknowledgement && fresh.lastInboundDate && meta.date < fresh.lastInboundDate) {
        report('older_reply'); return { updated: false, stageChanged: false, handled: true };
      }
      if (!await linkGmailThread(transaction, userId, fresh.id, meta.threadId)) throw new GmailRetrievalError('This conversation already belongs to another application.', 409);
      if (!confirmedStage && !detected && acknowledgement) {
        await transaction.application.update({ where: { id: fresh.id }, data: { ...(!fresh.gmailThreadId && { gmailThreadId: meta.threadId }), version: { increment: 1 } } });
        await transaction.timelineEvent.create({ data: { id: eventId, applicationId: fresh.id, eventType: 'APPLICATION_ACKNOWLEDGED', description: cryptoService.encrypt('Application acknowledgement received via Gmail'), createdAt: meta.date, metadata: { source: 'gmail' } } });
        report('acknowledgement');
        return { updated: false, stageChanged: false, handled: true, linked: true };
      }
      const ranks: Record<ApplicationStatus, number> = { APPLIED: 1, OA_TEST: 2, INTERVIEW: 3, OFFER: 4, REJECTED: 4, GHOSTED: 0 };
      const terminal = fresh.status === 'OFFER' || fresh.status === 'REJECTED';
      const advance = Boolean(detected && !terminal && detected !== fresh.status && (detected === 'REJECTED' || ranks[detected] > ranks[fresh.status]));
      if (existingEvent && !advance) {
        report('duplicate'); return { updated: false, stageChanged: false, handled: true };
      }
      const data: Prisma.ApplicationUpdateInput = { version: { increment: 1 }, hasReply: true, lastInboundDate: fresh.lastInboundDate && fresh.lastInboundDate > meta.date ? fresh.lastInboundDate : meta.date, nextFollowUpDate: null };
      // Keep a check-in that the user deliberately scheduled after this email.
      if (fresh.interviewCompletedAt && meta.date >= fresh.interviewCompletedAt && fresh.interviewFollowUpAt) {
        const latestCheckIn = await transaction.timelineEvent.findFirst({
          where: { applicationId: fresh.id, eventType: { in: ['INTERVIEW_COMPLETED', 'INTERVIEW_FOLLOW_UP_UPDATED'] } },
          orderBy: { createdAt: 'desc' }, select: { createdAt: true }
        });
        if (!latestCheckIn || meta.date >= latestCheckIn.createdAt) data.interviewFollowUpAt = null;
      }
      const newInterviewInvitation = fresh.status === 'INTERVIEW' && fresh.interviewCompletedAt
        && meta.date > fresh.interviewCompletedAt && detected === 'INTERVIEW'
        && /\b(?:interview invitation|invited to|invite you to|schedule (?:your |an? |the )?interview|interview (?:is |has been )?(?:scheduled|confirmed)|next (?:interview|round)|(?:second|third|final) (?:interview|round)|reschedul(?:e|ed|ing))\b/i.test(meta.subject + ' ' + gmailDecisionText(meta));
      if (newInterviewInvitation) {
        data.interviewCompletedAt = null;
        data.stageDueDate = this.extractDueDateFromEmail(meta.subject + ' ' + gmailDecisionText(meta), meta.date);
      }
      if (!fresh.gmailThreadId && meta.threadId) data.gmailThreadId = meta.threadId;
      if (advance && detected) {
        data.status = detected;
        data.assessmentSubmittedAt = null;
        data.interviewCompletedAt = null;
        data.interviewFollowUpAt = null;
        data.stageDueDate = detected === 'OA_TEST' || detected === 'INTERVIEW' ? this.extractDueDateFromEmail(`${meta.subject} ${gmailDecisionText(meta)}`, meta.date) : null;
      } else if (!terminal && (!detected || detected === fresh.status) &&
        (fresh.status === 'INTERVIEW' && !fresh.interviewCompletedAt || fresh.status === 'OA_TEST' && !fresh.assessmentSubmittedAt)) {
        const due = this.extractDueDateFromEmail(`${meta.subject} ${gmailDecisionText(meta)}`, meta.date);
        if (due) data.stageDueDate = due;
      }
      await transaction.application.update({ where: { id: fresh.id }, data });
      const eventData = { applicationId: fresh.id, createdAt: meta.date,
        eventType: advance ? 'STATUS_CHANGED' : detected === fresh.status ? 'STAGE_CONFIRMED' : 'REPLY_RECEIVED',
        description: cryptoService.encrypt(advance ? `Gmail updated the stage to ${detected}: ${meta.subject}` : `Recruiter reply: ${meta.subject}`),
        metadata: { source: confirmedStage ? 'gmail-review' : 'gmail', ...(confirmedStage ? { confirmedByUser: true } : {}), ...(advance && detected ? { previousStage: fresh.status, newStage: detected } : {}) }
      };
      if (existingEvent) await transaction.timelineEvent.update({ where: { id: eventId }, data: eventData });
      else await transaction.timelineEvent.create({ data: { id: eventId, ...eventData } });
      report(advance ? 'stage_updated' : terminal ? 'terminal_preserved' : !detected ? 'no_stage_detected' : detected === fresh.status ? 'stage_confirmed' : 'lower_stage_preserved', advance && detected ? detected : fresh.status);
      return { updated: true, stageChanged: advance, handled: true, linked: true };

  }

  /**
   * Directly syncs recent job confirmation emails, cold emails, and inbound OA/interview responses
   * High-performance engine:
   * 1. Uses targeted query filter (newer_than:45d) to avoid fetching unrelated spam/marketing
   * 2. Reuses authenticated client instead of 60x repeated token decryption
   * 3. Preloads user applications once into memory to eliminate 60x database queries and 1200x crypto decrypts
   * 4. Fetches messages in batches of 6; shared database slots bound concurrent SQL across syncs and workers
   */
  public async processGmailMessage(
    user: { id: string; email: string; preferences: unknown },
    meta: ExtractedEmailMetadata,
    applications?: PreparedApplication[],
    archivedThreads?: Set<string>
  ): Promise<GmailMessageOutcome> {
    const receipt = retrievalState(user.preferences)?.reviewResolutions?.find(item => item.id === meta.messageId);
    if (receipt && (receipt.action === 'ignore' || !receipt.needsStatusReview)) return { created: false, updated: false };
    if (meta.bulk || nonRecruitmentContent(meta.subject, gmailDecisionText(meta)) || meta.labels.some(label => label === 'SPAM' || label === 'TRASH') || this.isTransactionalOrSpam(meta.from, meta.subject)) return { created: false, updated: false };
    if (archivedThreads?.has(meta.threadId)) return { created: false, updated: false };
    if (!archivedThreads && (await withGmailDbSlot(() => gmailThreadOwner(prisma, user.id, meta.threadId)))?.isArchived) return { created: false, updated: false };
    if (receipt?.needsStatusReview) {
      if (meta.labels.includes('SENT') || emailAddress(meta.from) === user.email.toLowerCase()) return { created: false, updated: false };
      if (!receipt.applicationId) return { created: false, updated: false };
      return withGmailDbSlot(() => prisma.$transaction(async transaction => {
        const owners = await transaction.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "id" = ${user.id} AND "isArchived" = false AND "deletionRequestedAt" IS NULL FOR SHARE`;
        if (!owners.length) throw new Error('This account is unavailable.');
        const locked = await transaction.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Application" WHERE "id" = ${receipt.applicationId} AND "userId" = ${user.id} AND "isArchived" = false FOR UPDATE`;
        if (!locked.length) return { created: false, updated: false };
        const app = await transaction.application.findFirst({ where: { id: receipt.applicationId, userId: user.id, isArchived: false } });
        if (!app || app.status !== 'APPLIED') return { created: false, updated: false };
        const stage = this.classifyEmailStage(meta.subject, gmailDecisionText(meta));
        // Legacy detail edits did not always record a stage event. Defer any
        // card edited after its receipt to explicit review rather than guessing.
        if (stage !== 'REJECTED' || app.updatedAt > new Date(receipt.at) || roleConflictsWithEmail(cryptoService.safeDecrypt(app.roleTitle) || app.roleTitle, cryptoService.safeDecrypt(app.companyName) || app.companyName, explicitApplicationRole(meta.subject, meta.snippet))) return { created: false, updated: false, unmatchedStage: true };
        const result = await this.applyReviewedStatus(transaction, user.id, app.id, meta);
        return { created: false, updated: result.updated, stageChanged: result.stageChanged, applicationId: app.id };
      }));
    }
    const outbound = isOutboundGmail(meta, user.email);
    const portal = !outbound ? this.parsePortalApplication(meta.from, meta.to, meta.subject, gmailDecisionText(meta)) : null;
    const confirmation = !this.classifyEmailStage(meta.subject, gmailDecisionText(meta)) && Boolean(portal?.isApplication || applicationAcknowledgement(meta.subject, gmailDecisionText(meta)));
    if (confirmation && (!portal?.isApplication || !portal.companyName)) {
      const inbound = await this.processInboundStageProgression(user.id, user.email, meta, applications);
      return { created: false, updated: inbound.updated, stageChanged: inbound.stageChanged, applicationId: inbound.applicationId };
    }
    if (!outbound && !confirmation) {
      const inbound = await this.processInboundStageProgression(user.id, user.email, meta, applications);
      if (inbound.handled) return { created: false, updated: inbound.updated, stageChanged: inbound.stageChanged, applicationId: inbound.applicationId };
      // An unmatched status email must not become an invented new application.
      if (this.classifyEmailStage(meta.subject, gmailDecisionText(meta))) return { created: false, updated: false, unmatchedStage: true };
    }
    const parsed = outbound
      ? { isApplication: this.evaluateJobApplicationSignals(meta.subject), ...this.inferCompanyFromRecipient(meta.to, meta.subject), roleTitle: meta.subject }
      : portal!;
    if (!parsed?.isApplication || !parsed.companyName) return { created: false, updated: false };
    if (parsed.companyName.toLowerCase() === 'company') {
      if (outbound && /^(?:job application|application (?:for|to)|applying (?:for|as))\b/i.test(meta.subject.trim())) {
        return { created: false, updated: false, unmatchedStage: true, reviewReason: 'unknown_company' };
      }
      return { created: false, updated: false };
    }
    const senderDomain = emailAddress(outbound ? meta.to : meta.from).split('@')[1] || '';
    const platforms = /(?:^|\.)(?:gmail\.com|yahoo\.com|outlook\.com|hotmail\.com|greenhouse\.io|lever\.co|workday\.com|myworkdayjobs\.com|myworkday\.com|ashbyhq\.com|smartrecruiters\.com|naukri\.com|linkedin\.com|indeed\.com)$/i;
    const domain = senderDomain && !platforms.test(senderDomain) ? senderDomain : null;
    const eventId = gmailEventId(user.id, meta.messageId);
    const url = jobPostingUrl(meta.snippet);
    try {
      const outcome = await withGmailDbSlot(() => prisma.$transaction(async transaction => {
        // Same short owner lock as Saved Jobs.apply; Google reads happen outside it.
        const owner = await transaction.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "id" = ${user.id} AND "isArchived" = false AND "deletionRequestedAt" IS NULL FOR UPDATE`;
        if (!owner.length) throw new Error('This account is unavailable.');
        if (await transaction.timelineEvent.findUnique({ where: { id: eventId }, select: { id: true } })) return { kind: 'skipped' as const };
        const thread = await gmailThreadOwner(transaction, user.id, meta.threadId);
        if (thread?.isArchived) return { kind: 'skipped' as const };
        const rows = await transaction.application.findMany({
          where: { userId: user.id, isArchived: false },
          select: { id: true, companyName: true, roleTitle: true, jobUrl: true, appliedDate: true, gmailThreadId: true }
        });
        const matches = thread ? [] : matchOpportunityApplications(rows.map(row => ({
          ...row, companyName: cryptoService.safeDecrypt(row.companyName) || row.companyName,
          roleTitle: cryptoService.safeDecrypt(row.roleTitle) || row.roleTitle, jobUrl: cryptoService.safeDecrypt(row.jobUrl)
        })), { companyName: parsed.companyName, roleTitle: parsed.roleTitle, jobUrl: url, appliedDate: meta.date });
        const unique = matches.length === 1 && matches[0].confidence === 'exact' ? matches[0] : null;
        if (!thread && matches.length && !unique) return { kind: 'review' as const };
        const targetId = thread?.id || unique?.id;
        if (targetId) {
          const locked = await transaction.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Application" WHERE "id" = ${targetId} AND "userId" = ${user.id} AND "isArchived" = false FOR UPDATE`;
          if (!locked.length) return { kind: 'skipped' as const };
          const current = await transaction.application.findFirst({ where: { id: targetId, userId: user.id, isArchived: false }, select: { id: true, gmailThreadId: true, lastOutboundDate: true, roleTitle: true, companyName: true } });
          if (!current) return { kind: 'skipped' as const };
          if (roleConflictsWithEmail(cryptoService.safeDecrypt(current.roleTitle) || current.roleTitle, cryptoService.safeDecrypt(current.companyName) || current.companyName, explicitApplicationRole(meta.subject, meta.snippet))) return { kind: 'review' as const };
          if (!await linkGmailThread(transaction, user.id, targetId, meta.threadId)) throw new GmailRetrievalError('This conversation already belongs to another application.', 409);
          await transaction.application.update({ where: { id: targetId, userId: user.id, isArchived: false }, data: {
            version: { increment: 1 },
            ...(!current.gmailThreadId && { gmailThreadId: meta.threadId }),
            ...(outbound && (!current.lastOutboundDate || meta.date > current.lastOutboundDate) && { lastOutboundDate: meta.date })
          } });
          await transaction.timelineEvent.create({ data: { id: eventId, applicationId: targetId, eventType: outbound ? 'EMAIL_SENT' : 'APPLICATION_ACKNOWLEDGED',
            description: cryptoService.encrypt(outbound ? 'Application email linked to the existing card' : 'Gmail confirmation linked to the existing card'),
            metadata: { source: 'gmail', linkedExisting: true }, createdAt: meta.date } });
          return { kind: 'linked' as const, applicationId: targetId };
        }
        const dismissed = await transaction.application.findMany({
          where: { userId: user.id, isArchived: true },
          select: { companyName: true, companyDomain: true, roleTitle: true, updatedAt: true }
        });
        if (dismissed.some(app => wasGmailApplicationDismissed({
          companyName: parsed.companyName, companyDomain: domain, roleTitle: parsed.roleTitle,
          date: meta.date, text: `${meta.subject} ${meta.snippet}`
        }, { ...app, companyName: cryptoService.safeDecrypt(app.companyName) || app.companyName,
          roleTitle: cryptoService.safeDecrypt(app.roleTitle) || app.roleTitle }))) return { kind: 'skipped' as const };
        const application = await transaction.application.create({ data: {
          userId: user.id, companyName: cryptoService.encrypt(parsed.companyName.slice(0, 200)), companyDomain: domain,
          roleTitle: cryptoService.encrypt(parsed.roleTitle.slice(0, 200)), notes: cryptoService.encrypt('Source: Gmail'),
          ...(url && { jobUrl: cryptoService.encrypt(url) }), status: 'APPLIED', priority: 'MEDIUM', appliedDate: meta.date, gmailThreadId: meta.threadId,
          ...(outbound && { lastOutboundDate: meta.date }), nextFollowUpDate: nextFollowUpDate(meta.date, user.preferences),
          timeline: { create: { id: eventId, eventType: outbound ? 'EMAIL_SENT' : 'APPLICATION_ACKNOWLEDGED',
            description: cryptoService.encrypt(outbound ? 'Application sent via Gmail' : 'Application acknowledgement received via Gmail'),
            metadata: { source: 'gmail' }, createdAt: meta.date } }
        } });
        if (!await linkGmailThread(transaction, user.id, application.id, meta.threadId)) throw new GmailRetrievalError('This conversation already belongs to another application.', 409);
        return { kind: 'created' as const, application };
      }));
      if (outcome.kind === 'review') return { created: false, updated: false, unmatchedStage: true, reviewReason: 'possible_duplicate' };
      if (outcome.kind === 'linked') {
        const cached = applications?.find(app => app.id === outcome.applicationId);
        if (cached && !cached.gmailThreadId) cached.gmailThreadId = meta.threadId;
        if (cached) cached.gmailThreadIds = [...new Set([...(cached.gmailThreadIds || []), meta.threadId])];
        return { created: false, updated: false, linked: true, applicationId: outcome.applicationId };
      }
      if (outcome.kind === 'skipped') return { created: false, updated: false };
      const created = outcome.application;
      if (applications) applications.push({ id: created.id, companyName: created.companyName, decryptedCompanyName: parsed.companyName.slice(0, 200), companyDomain: domain, roleTitle: created.roleTitle, status: created.status, gmailThreadId: created.gmailThreadId, gmailThreadIds: [meta.threadId] });
      return { created: true, updated: false, applicationId: created.id };
    } catch (error) {
      if (isUniqueConstraintViolation(error)) return { created: false, updated: false };
      throw error;
    }
  }

  /** Resume bounded initial pages and incremental history using a private PostgreSQL checkpoint. */
  public async syncMailbox(userId: string, leaseToken?: string): Promise<MailboxSyncResult> {
    const user = await withGmailDbSlot(() => prisma.user.findUnique({
      where: { id: userId, isArchived: false }, select: { id: true, email: true, encryptedGoogleToken: true, preferences: true }
    }));
    if (!user?.encryptedGoogleToken) throw new GmailRetrievalError('Connect Gmail before syncing.', 400);
    if (!hasGmailReadAccess(user.preferences)) throw new GmailRetrievalError('Reconnect Gmail to grant read-only access for application reply detection.', 401);
    const gmail = await this.getAuthenticatedGmailClient(userId);
    let state = retrievalState(user.preferences);
    const save = async () => {
      if (state) state = pruneGmailReview(state);
      gmailRetrievalSchema.parse(state);
      const stored = await withGmailDbSlot(() => prisma.$executeRaw`
        UPDATE "User" SET "preferences" = jsonb_set(COALESCE("preferences", '{}'::jsonb), '{gmailRetrieval}', ${JSON.stringify(state)}::jsonb, true)
        WHERE "id" = ${userId} AND "isArchived" = false AND (${leaseToken || null}::text IS NULL OR "gmailSyncLeaseToken" = ${leaseToken || null})`);
      if (!stored) throw new GmailRetrievalError('Sync ownership changed. Refresh and try again.', 409);
    };
    const initialize = async (): Promise<GmailRetrievalState> => {
      const profile = await gmail.users.getProfile({ userId: 'me' }, { timeout: 15_000 }).catch(rethrowGmailError);
      if (!profile.data.historyId) throw new GmailRetrievalError('Gmail did not return a retrieval cursor.', 502);
      return { cursor: String(profile.data.historyId), cutoff: new Date(Date.now() - 45 * 86_400_000).toISOString(), classificationVersion: GMAIL_CONTENT_VERSION, snapshotPages: 0, snapshotComplete: false };
    };
    if (!state) { state = await initialize(); await save(); }
    state = pruneGmailReview(state); await save();
    const recheckOlderClassification = state.classificationVersion !== GMAIL_CONTENT_VERSION;
    const rows = await withGmailDbSlot(() => prisma.application.findMany({
      where: { userId }, select: { id: true, companyName: true, companyDomain: true, roleTitle: true, status: true, gmailThreadId: true, isArchived: true, emailThreads: { select: { threadId: true } } }
    }));
    state = queueLegacyGmailReviews(state, rows); await save();
    const applications: PreparedApplication[] = rows.filter(app => !app.isArchived).map(app => ({ ...app, gmailThreadIds: app.emailThreads?.map(link => link.threadId) || [], decryptedCompanyName: cryptoService.safeDecrypt(app.companyName) || app.companyName }));
    const applicationRevision = () => createHash('sha256').update(JSON.stringify(applications.map(app => [app.id, app.companyName, app.roleTitle, app.gmailThreadId, [...(app.gmailThreadIds || [])].sort()]).sort((left, right) => String(left[0]).localeCompare(String(right[0]))))).digest('hex');
    const archived = new Set(rows.filter(app => app.isArchived).flatMap(app => [app.gmailThreadId, ...(app.emailThreads?.map(link => link.threadId) || [])].filter((id): id is string => Boolean(id))));
    let syncedCount = 0, scannedCount = 0, failedCount = 0;
    const changes = new Map<string, GmailSyncChange['kind']>();
    const countedMessages = new Set<string>();
    const counts = { createdCount: 0, statusChangedCount: 0, linkedCount: 0, replyCount: 0, skippedCount: 0 };
    const failureCounts = new Map<GmailFailureCategory, number>();
    const recordFailure = (category: GmailFailureCategory) => failureCounts.set(category, (failureCounts.get(category) || 0) + 1);
    let initialScanFinished = false;
    const processIds = async (messageIds: string[]): Promise<string[]> => {
      const resolved = new Set((state!.reviewResolutions || []).filter(item => item.action === 'ignore' || !item.needsStatusReview).map(item => item.id));
      const batch = messageIds.slice(0, 100).filter(id => !resolved.has(id));
      const remaining = messageIds.slice(100);
      const metadata: ExtractedEmailMetadata[] = [];
      const failed: string[] = [];
      for (let offset = 0; offset < batch.length; offset += 6) {
        await Promise.all(batch.slice(offset, offset + 6).map(async id => {
          try {
            const meta = await this.fetchMessageMetadata(userId, id, gmail);
            if (meta && !archived.has(meta.threadId) && (meta.date.getTime() >= Date.parse(state!.cutoff) || state!.unmatchedIds?.includes(id))) {
              metadata.push(await this.enrichMessageForClassification(userId, user.email, meta, applications, gmail));
            }
          }
          catch (error) {
            if (isGmailAuthorizationError(error)) throw new GmailRetrievalError('Gmail permission expired. Reconnect Gmail and try again.', 401);
            if (!isGmailHistoryExpired(error)) { failed.push(id); recordFailure(classifyGmailFailure(error, 'gmail')); }
            else {
              if (state!.unmatchedIds) state!.unmatchedIds = state!.unmatchedIds.filter(saved => saved !== id);
              const receipt = state!.reviewResolutions?.find(item => item.id === id);
              if (receipt?.needsStatusReview) receipt.needsStatusReview = false;
            }
          }
        }));
      }
      metadata.sort((left, right) => left.date.getTime() - right.date.getTime() || left.messageId.localeCompare(right.messageId));
      for (const meta of metadata) {
        if (meta.date.getTime() < Date.parse(state!.cutoff) && !state!.unmatchedIds?.includes(meta.messageId)) continue;
        try {
          const preferences = user.preferences && typeof user.preferences === 'object' && !Array.isArray(user.preferences) ? user.preferences : {};
          const outcome = await this.processGmailMessage({ ...user, preferences: { ...preferences, gmailRetrieval: state } }, meta, applications, archived);
          const receipt = state!.reviewResolutions?.find(item => item.id === meta.messageId && item.needsStatusReview);
          if (receipt && !outcome.unmatchedStage) receipt.needsStatusReview = false;
          if (outcome.created || outcome.updated || outcome.linked) syncedCount++;
          if (!countedMessages.has(meta.messageId)) {
            if (!outcome.unmatchedStage) countedMessages.add(meta.messageId);
            if (outcome.created) counts.createdCount++;
            else if (outcome.stageChanged) counts.statusChangedCount++;
            else if (outcome.linked) counts.linkedCount++;
            else if (outcome.updated) counts.replyCount++;
            else if (!outcome.unmatchedStage) counts.skippedCount++;
          }
          if (outcome.applicationId && (outcome.created || outcome.updated || outcome.linked)) {
            const kind = outcome.created ? 'created' : outcome.stageChanged ? 'status' : outcome.linked ? 'linked' : 'reply';
            if (kind === 'status' || !changes.has(outcome.applicationId)) changes.set(outcome.applicationId, kind);
          }
          if (outcome.unmatchedStage && !state!.snapshotComplete) {
            const deferred = new Set(state!.deferredIds || []);
            if (deferred.size >= 500 && !deferred.has(meta.messageId)) { failed.push(meta.messageId); recordFailure('review_capacity'); continue; }
            deferred.add(meta.messageId); state!.deferredIds = [...deferred];
          } else if (outcome.unmatchedStage) {
            const unmatched = new Set(state!.unmatchedIds || []);
            if (unmatched.size >= 500 && !unmatched.has(meta.messageId)) { failed.push(meta.messageId); recordFailure('review_capacity'); continue; }
            if (!unmatched.size) state!.unmatchedRetryKey = applicationRevision();
            unmatched.add(meta.messageId); state!.unmatchedIds = [...unmatched];
            state!.unmatchedSeenAt = { ...state!.unmatchedSeenAt, [meta.messageId]: state!.unmatchedSeenAt?.[meta.messageId] || new Date().toISOString() };
            state!.unmatchedReasons = { ...state!.unmatchedReasons, [meta.messageId]: outcome.reviewReason || state!.unmatchedReasons?.[meta.messageId] || 'status' };
          } else if (state!.unmatchedIds?.includes(meta.messageId)) {
            state!.unmatchedIds = state!.unmatchedIds.filter(id => id !== meta.messageId);
          }
        }
        catch (error) { failed.push(meta.messageId); recordFailure(classifyGmailFailure(error, 'processing')); }
      }
      scannedCount += batch.length; failedCount += failed.length;
      return [...new Set([...failed, ...remaining])];
    };
    const processPending = async (): Promise<boolean> => {
      const pending = state!.pending;
      if (!pending) return true;
      const ids = await processIds(pending.ids);
      if (ids.length) { state!.pending = { ...pending, ids }; await save(); return false; }
      if (pending.kind === 'snapshot') {
        state!.snapshotPages++;
        state!.snapshotPageToken = pending.nextPageToken;
        state!.snapshotComplete = !pending.nextPageToken || state!.snapshotPages >= 5;
        initialScanFinished = state!.snapshotComplete;
        if (state!.snapshotPages >= 5 && pending.nextPageToken) state!.initialLimitReached = true;
      } else if (pending.kind === 'history') {
        state!.historyPageToken = pending.nextPageToken;
        if (!pending.nextPageToken && pending.nextCursor) state!.cursor = pending.nextCursor;
      }
      delete state!.pending; state = pruneGmailReview(state!); await save(); return true;
    };
    const result = async (): Promise<MailboxSyncResult> => {
      const hasMore = !state!.snapshotComplete || Boolean(state!.pending || state!.historyPageToken || state!.deferredIds?.length || state!.unmatchedRetryIds?.length);
      const unmatchedCount = state!.unmatchedIds?.length || 0;
      const failures = [...failureCounts].map(([category, count]) => gmailFailure(category, count));
      if (failures.length) console.warn(JSON.stringify({ event: 'gmail_sync_partial', failures: failures.map(({ category, count }) => ({ category, count })) }));
      const reviewMessage = unmatchedCount ? ` ${unmatchedCount} email(s) need review. Open Review emails to link, create or ignore them. Unresolved emails are retained for 90 days.` : '';
      const changedIds = [...changes.keys()].slice(0, 5);
      const changedRows = changedIds.length ? await withGmailDbSlot(() => prisma.application.findMany({ where: { id: { in: changedIds }, userId, isArchived: false }, select: { id: true, companyName: true, roleTitle: true, status: true } })) : [];
      const summaries: GmailSyncChange[] = changedRows.filter(app => changedIds.includes(app.id)).map(app => ({ applicationId: app.id, companyName: cryptoService.safeDecrypt(app.companyName) || app.companyName, roleTitle: cryptoService.safeDecrypt(app.roleTitle) || app.roleTitle, status: app.status, kind: changes.get(app.id)! }));
      const breakdown = `${counts.createdCount} new, ${counts.statusChangedCount} status change(s), ${counts.linkedCount} confirmation(s) linked, ${counts.replyCount} reply update(s).`;
      return { syncedCount, scannedCount, failedCount, ...counts, changes: summaries, partial: failedCount > 0, hasMore, unmatchedCount, needsReview: unmatchedCount > 0, failures,
        message: (failedCount ? `Gmail check incomplete. ${breakdown} ${failedCount} message(s) could not be processed. Sync again to retry.`
          : hasMore ? `Checked ${scannedCount} message(s). ${breakdown} More mail remains; Sync again to continue.`
            : `Gmail check completed. ${breakdown}${initialScanFinished ? ' Initial import checked up to 500 messages and only imported applications from the last 45 days.' : ''}`) + (summaries.length ? ` Recent applications: ${summaries.map(app => `${app.companyName} — ${app.roleTitle} (${app.status})`).join('; ')}.` : '') + (failures.length ? ' ' + failures.map(item => `${item.count}: ${item.message}`).join(' ') : '') + reviewMessage };
    };
    let retriedUnmatched = false;
    const retryUnmatched = async () => {
      if (retriedUnmatched || !state!.snapshotComplete || !state!.unmatchedIds?.length) return;
      const revision = applicationRevision();
      if (state!.unmatchedRetryKey !== revision) {
        state!.unmatchedRetryIds = [...state!.unmatchedIds]; state!.unmatchedRetryKey = revision;
      }
      if (!state!.unmatchedRetryIds?.length) return;
      retriedUnmatched = true;
      // Independent retry work must never replace an unfinished history page.
      await save(); state!.unmatchedRetryIds = await processIds(state!.unmatchedRetryIds); await save();
    };
    await retryUnmatched();
    if (!await processPending()) return result();
    if (recheckOlderClassification) {
      // Recheck previously skipped emails once after upgrading the classifier.
      // Complete any saved page first, preserving its IDs and history cursor.
      state.classificationVersion = GMAIL_CONTENT_VERSION; state.snapshotPages = 0; state.snapshotComplete = false;
      state.snapshotPageToken = undefined; state.initialLimitReached = false;
      state.cutoff = new Date(Date.now() - 45 * 86_400_000).toISOString();
      await save();
    }
    if (!state.snapshotComplete) {
      // Bound the recovery scan to 500 messages; dates are checked before processing.
      const page = await gmail.users.messages.list({ userId: 'me', includeSpamTrash: false, maxResults: 100, pageToken: state.snapshotPageToken }, { timeout: 15_000 }).catch(rethrowGmailError);
      state.pending = { kind: 'snapshot', ids: [...new Set((page.data.messages || []).flatMap(message => message.id ? [message.id] : []))], nextPageToken: page.data.nextPageToken || undefined };
      await save();
      if (!await processPending()) return result();
    }
    if (state.snapshotComplete && state.deferredIds?.length) {
      state.pending = { kind: 'deferred', ids: state.deferredIds }; delete state.deferredIds;
      await save(); if (!await processPending()) return result();
    }
    try {
      const page = await gmail.users.history.list({ userId: 'me', startHistoryId: state.cursor, historyTypes: ['messageAdded'], maxResults: 100, pageToken: state.historyPageToken }, { timeout: 15_000 });
      const ids = [...new Set((page.data.history || []).flatMap(history => (history.messagesAdded || []).flatMap(item => item.message?.id ? [item.message.id] : [])))];
      state.pending = { kind: 'history', ids, nextPageToken: page.data.nextPageToken || undefined, nextCursor: String(page.data.historyId || state.cursor) };
      await save(); await processPending();
    } catch (error) {
      if (isGmailHistoryExpired(error)) {
        const retained = { unmatchedIds: state.unmatchedIds, unmatchedSeenAt: state.unmatchedSeenAt, unmatchedReasons: state.unmatchedReasons, reviewResolutions: state.reviewResolutions, unmatchedRetryIds: state.unmatchedRetryIds, unmatchedRetryKey: state.unmatchedRetryKey };
        state = { ...await initialize(), ...retained }; await save();
        return { ...await result(), hasMore: true, message: 'Gmail history expired. Recovery is ready; Sync again to continue the bounded import.' };
      }
      if (isGmailAuthorizationError(error)) throw new GmailRetrievalError('Gmail permission expired. Reconnect Gmail and try again.', 401);
      throw error;
    }
    await retryUnmatched();
    return result();
  }
}

export const gmailService = new GmailService();
export default gmailService;
