import { createHmac } from 'node:crypto';
import { prisma, Prisma } from '@applytrack/database';
import { cryptoService } from '../../services/crypto.service.js';
import { env } from '../../config/env.js';
import { nextFollowUpDate } from '../../services/followup-cadence.js';
import { normalizeJobUrl, SavedJobInput, SavedJobUpdate } from './saved-jobs.schemas.js';
import { matchOpportunityApplications } from '../../services/application-identity.js';

const summarySelect = { id: true, companyName: true, roleTitle: true, jobUrl: true, location: true, salaryRange: true,
  priority: true, deadline: true, applicationId: true, appliedAt: true, createdAt: true, updatedAt: true } satisfies Prisma.SavedJobSelect;
type SummaryRow = Prisma.SavedJobGetPayload<{ select: typeof summarySelect }>;
export interface SavedJobMatch { id: string; kind: 'saved' | 'application'; companyName: string; roleTitle: string; reason: 'url' | 'company-role' | 'company'; fromGmail?: boolean; appliedDate?: Date }
export class SavedJobError extends Error {
  constructor(message: string, public readonly statusCode: number, public readonly matches: SavedJobMatch[] = []) { super(message); }
}
const decode = (value: string | null) => value ? cryptoService.decrypt(value) : null;
const encode = (value: string | null | undefined) => value?.trim() ? cryptoService.encrypt(value.trim()) : null;
const fingerprint = (value: string | null | undefined) => value ? createHmac('sha256', Buffer.from(env.TOKEN_ENCRYPTION_KEY, 'hex')).update(normalizeJobUrl(value)).digest('hex') : null;
function summary(row: SummaryRow) {
  return { id: row.id, priority: row.priority, deadline: row.deadline, applicationId: row.applicationId, appliedAt: row.appliedAt,
    createdAt: row.createdAt, updatedAt: row.updatedAt, companyName: cryptoService.decrypt(row.companyName), roleTitle: cryptoService.decrypt(row.roleTitle),
    jobUrl: decode(row.jobUrl), location: decode(row.location), salaryRange: decode(row.salaryRange) };
}
function content(data: SavedJobUpdate) {
  const result: Prisma.SavedJobUncheckedUpdateInput = {};
  if (data.companyName !== undefined) result.companyName = cryptoService.encrypt(data.companyName);
  if (data.roleTitle !== undefined) result.roleTitle = cryptoService.encrypt(data.roleTitle);
  for (const key of ['location', 'salaryRange', 'jobDescription', 'notes', 'jobUrl'] as const) if (data[key] !== undefined) result[key] = encode(data[key]);
  if (data.jobUrl !== undefined) result.urlFingerprint = fingerprint(data.jobUrl);
  if (data.priority !== undefined) result.priority = data.priority;
  if (data.deadline !== undefined) result.deadline = data.deadline ? new Date(`${data.deadline}T00:00:00Z`) : null;
  return result;
}
async function activeOwner(transaction: Prisma.TransactionClient, userId: string): Promise<void> {
  // Serialize wishlist writes for one owner and coordinate with account deletion.
  const rows = await transaction.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "id" = ${userId} AND "isArchived" = false AND "deletionRequestedAt" IS NULL FOR UPDATE`;
  if (!rows.length) throw new SavedJobError('This account is unavailable.', 403);
}
interface ApplicationCandidate { id: string; companyName: string; roleTitle: string; jobUrl: string | null; gmailThreadId: string | null; appliedDate?: Date }
function matchApplications(rows: ApplicationCandidate[], job: { companyName: string; roleTitle: string; jobUrl?: string | null }, exactUrlOnly = false): SavedJobMatch[] {
  const targetUrl = job.jobUrl ? normalizeJobUrl(job.jobUrl) : null;
  const applications = rows.map(row => ({ ...row, companyName: cryptoService.safeDecrypt(row.companyName) || '',
    roleTitle: cryptoService.safeDecrypt(row.roleTitle) || '', jobUrl: cryptoService.safeDecrypt(row.jobUrl) }));
  // User-confirmed links can refer to older applications. Keep Gmail's automatic
  // seven-day matching window separate from these suggestions and duplicate checks.
  const identities = new Map(exactUrlOnly ? [] : matchOpportunityApplications(applications, job).map(match => [match.id, match]));
  return applications.flatMap<SavedJobMatch>(row => {
    const { companyName, roleTitle } = row;
    const url = row.jobUrl;
    let urlMatches = false;
    if (targetUrl && url) try { urlMatches = normalizeJobUrl(url) === targetUrl; } catch { /* Legacy invalid links cannot match by URL. */ }
    const identity = identities.get(row.id);
    if (!urlMatches && !identity) return [];
    return [{ id: row.id, kind: 'application', companyName, roleTitle, reason: urlMatches ? 'url' : identity!.reason,
      fromGmail: Boolean(row.gmailThreadId), appliedDate: row.appliedDate }];
  }).sort((left, right) => {
    const rank = { url: 0, 'company-role': 1, company: 2 };
    return rank[left.reason] - rank[right.reason] || (right.appliedDate?.getTime() || 0) - (left.appliedDate?.getTime() || 0);
  }).slice(0, 5);
}
async function applicationMatches(client: Prisma.TransactionClient, userId: string, job: { companyName: string; roleTitle: string; jobUrl?: string | null }, exactUrlOnly = false): Promise<SavedJobMatch[]> {
  const rows = await client.application.findMany({ where: { userId, isArchived: false }, select: { id: true, companyName: true, roleTitle: true, jobUrl: true, gmailThreadId: true, appliedDate: true } });
  return matchApplications(rows, job, exactUrlOnly);
}
async function duplicates(client: Prisma.TransactionClient, userId: string, job: { companyName: string; roleTitle: string; jobUrl?: string | null }, excludeId?: string): Promise<SavedJobMatch[]> {
  if (!job.jobUrl) return [];
  const saved = await client.savedJob.findMany({ where: { userId, isArchived: false, urlFingerprint: fingerprint(job.jobUrl), ...(excludeId && { id: { not: excludeId } }) }, select: summarySelect, take: 5 });
  return [...saved.map(row => ({ id: row.id, kind: 'saved' as const, companyName: cryptoService.decrypt(row.companyName), roleTitle: cryptoService.decrypt(row.roleTitle), reason: 'url' as const })), ...await applicationMatches(client, userId, job, true)];
}

export const savedJobsService = {
  async list(userId: string) {
    const rows = await prisma.savedJob.findMany({ where: { userId, isArchived: false }, select: summarySelect, orderBy: { createdAt: 'desc' } });
    const jobs = rows.map(summary);
    // Match locally in this request, once per application set. No Gmail calls or polling.
    const applications = jobs.length ? await prisma.application.findMany({ where: { userId, isArchived: false }, select: { id: true, companyName: true, roleTitle: true, jobUrl: true, gmailThreadId: true, appliedDate: true } }) : [];
    const activeIds = new Set(applications.map(application => application.id));
    return jobs.map(job => {
      const applicationUnavailable = Boolean(job.appliedAt && (!job.applicationId || !activeIds.has(job.applicationId)));
      return { ...job, applicationUnavailable, matches: !job.appliedAt || applicationUnavailable ? matchApplications(applications, job) : [] };
    });
  },
  async get(userId: string, id: string) {
    const row = await prisma.savedJob.findFirst({ where: { id, userId, isArchived: false } });
    if (!row) throw new SavedJobError('Saved job not found.', 404);
    return { ...summary(row), jobDescription: decode(row.jobDescription), notes: decode(row.notes) };
  },
  async export(userId: string) {
    const rows = await prisma.savedJob.findMany({ where: { userId, isArchived: false }, orderBy: { createdAt: 'desc' } });
    return rows.map(row => ({ ...summary(row), jobDescription: decode(row.jobDescription), notes: decode(row.notes) }));
  },
  async create(userId: string, data: SavedJobInput) {
    return prisma.$transaction(async transaction => {
      await activeOwner(transaction, userId);
      const existing = await transaction.savedJob.findUnique({ where: { userId_createRequestId: { userId, createRequestId: data.createRequestId } } });
      if (existing) return { ...summary(existing), jobDescription: decode(existing.jobDescription), notes: decode(existing.notes) };
      const matches = data.allowDuplicate ? [] : await duplicates(transaction, userId, data);
      if (matches.length) throw new SavedJobError('This job link is already saved or tracked.', 409, matches);
      const row = await transaction.savedJob.create({ data: {
        userId, createRequestId: data.createRequestId, companyName: cryptoService.encrypt(data.companyName), roleTitle: cryptoService.encrypt(data.roleTitle),
        jobUrl: encode(data.jobUrl), urlFingerprint: fingerprint(data.jobUrl), location: encode(data.location), salaryRange: encode(data.salaryRange),
        jobDescription: encode(data.jobDescription), notes: encode(data.notes), priority: data.priority || 'MEDIUM', deadline: data.deadline ? new Date(`${data.deadline}T00:00:00Z`) : null
      } });
      return { ...summary(row), jobDescription: decode(row.jobDescription), notes: decode(row.notes) };
    });
  },
  async update(userId: string, id: string, data: SavedJobUpdate) {
    return prisma.$transaction(async transaction => {
      await activeOwner(transaction, userId);
      const row = await transaction.savedJob.findFirst({ where: { id, userId, isArchived: false, appliedAt: null } });
      if (!row) throw new SavedJobError('This saved job is unavailable or already applied.', 404);
      const plain = summary(row);
      const matches = data.allowDuplicate || !data.jobUrl ? [] : await duplicates(transaction, userId, { ...plain, ...data, companyName: data.companyName || plain.companyName, roleTitle: data.roleTitle || plain.roleTitle }, id);
      if (matches.length) throw new SavedJobError('This job link is already saved or tracked.', 409, matches);
      const updated = await transaction.savedJob.update({ where: { id }, data: content(data) });
      return { ...summary(updated), jobDescription: decode(updated.jobDescription), notes: decode(updated.notes) };
    });
  },
  async archive(userId: string, id: string) {
    return prisma.$transaction(async transaction => {
      await activeOwner(transaction, userId);
      const result = await transaction.savedJob.updateMany({ where: { id, userId, isArchived: false }, data: { isArchived: true } });
      if (!result.count) throw new SavedJobError('Saved job not found.', 404);
      return { archived: true };
    });
  },
  async apply(userId: string, id: string, appliedDate: string, allowDuplicate = false, applicationId?: string) {
    return prisma.$transaction(async transaction => {
      await activeOwner(transaction, userId);
      const job = await transaction.savedJob.findFirst({ where: { id, userId, isArchived: false } });
      if (!job) throw new SavedJobError('Saved job not found.', 404);
      if (job.appliedAt) {
        const activeLink = job.applicationId && await transaction.application.findFirst({
          where: { id: job.applicationId, userId, isArchived: false }, select: { id: true }
        });
        if (activeLink) {
          if (applicationId && applicationId !== activeLink.id) throw new SavedJobError('This job is already linked to another application.', 409);
          return { applicationId: activeLink.id, alreadyApplied: true };
        }
        if (!applicationId) throw new SavedJobError('The linked application is no longer available. Choose an existing application to relink.', 409);
      }
      if (applicationId) {
        const application = await transaction.application.findFirst({ where: { id: applicationId, userId, isArchived: false }, select: { id: true, appliedDate: true } });
        if (!application) throw new SavedJobError('Application not found.', 404);
        await transaction.savedJob.update({ where: { id }, data: { applicationId, appliedAt: application.appliedDate } });
        return { applicationId, alreadyApplied: false };
      }
      const plain = summary(job);
      const matches = allowDuplicate ? [] : await applicationMatches(transaction, userId, plain);
      if (matches.length) throw new SavedJobError('A matching application may already be in your pipeline. Link it or confirm a separate application.', 409, matches);
      const appliedAt = new Date(`${appliedDate}T00:00:00Z`);
      const owner = await transaction.user.findUnique({ where: { id: userId }, select: { preferences: true } });
      const description = decode(job.jobDescription);
      const notes = [decode(job.notes), description ? `Job description:\n${description}` : null, job.deadline ? `Original application deadline: ${job.deadline.toISOString().slice(0, 10)}` : null].filter(Boolean).join('\n\n');
      const application = await transaction.application.create({ data: {
        userId, companyName: job.companyName, roleTitle: job.roleTitle, location: job.location, salaryRange: job.salaryRange, jobUrl: job.jobUrl,
        notes: encode(notes), priority: job.priority, status: 'APPLIED', appliedDate: appliedAt,
        nextFollowUpDate: nextFollowUpDate(appliedAt, owner?.preferences),
        timeline: { create: { eventType: 'STATUS_CHANGED', description: 'Moved from Saved Jobs to Applied', metadata: { savedJobId: job.id }, createdAt: appliedAt } }
      }, select: { id: true } });
      await transaction.savedJob.update({ where: { id }, data: { applicationId: application.id, appliedAt } });
      return { applicationId: application.id, alreadyApplied: false };
    });
  }
};
