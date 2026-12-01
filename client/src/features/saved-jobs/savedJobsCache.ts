import { applicationsCache } from '../applications/cache/applicationsCache.js';
import type { ApplicationCacheSession } from '../applications/cache/applicationsCache.js';
import { isSavedJobSummary, SavedJobSummary } from './savedJobs.types.js';

const prefix = 'applytrack_saved_jobs:v1:';
const ttl = 30 * 60_000;
let token: string | null = null;
let revision = 0;
export interface SavedJobsSnapshot { session: ApplicationCacheSession; revision: number }
export const savedJobsCache = {
  changeKey(userId: string): string { return `${prefix}${userId}:changed`; },
  capture(): SavedJobsSnapshot | null {
    const session = applicationsCache.getSession();
    if (token !== (session?.token || null)) { token = session?.token || null; revision++; }
    return session ? { session, revision } : null;
  },
  sameSession(snapshot: SavedJobsSnapshot | null): boolean {
    return Boolean(snapshot && applicationsCache.isSameSession(snapshot.session));
  },
  current(snapshot: SavedJobsSnapshot | null): boolean {
    return Boolean(this.sameSession(snapshot) && snapshot?.revision === revision);
  },
  read(): SavedJobSummary[] | null {
    const snapshot = this.capture();
    if (!snapshot) return null;
    try {
      const value = JSON.parse(localStorage.getItem(prefix + snapshot.session.userId) || 'null') as { userId?: string; expiresAt?: number; jobs?: unknown } | null;
      return value?.userId === snapshot.session.userId && typeof value.expiresAt === 'number' && Number.isFinite(value.expiresAt)
        && value.expiresAt > Date.now() && value.expiresAt <= Date.now() + ttl && Array.isArray(value.jobs) && value.jobs.every(isSavedJobSummary) ? value.jobs : null;
    } catch { return null; }
  },
  write(snapshot: SavedJobsSnapshot | null, jobs: SavedJobSummary[]): void {
    if (!snapshot || !this.current(snapshot)) return;
    // Keep the persisted shape explicit even if a future list response includes details.
    const summaries = jobs.map(job => ({ id: job.id, companyName: job.companyName, roleTitle: job.roleTitle, jobUrl: job.jobUrl,
      location: job.location, salaryRange: job.salaryRange, priority: job.priority, deadline: job.deadline,
      applicationId: job.applicationId, appliedAt: job.appliedAt, createdAt: job.createdAt, updatedAt: job.updatedAt,
      matches: job.matches?.map(match => ({ id: match.id, kind: match.kind, companyName: match.companyName, roleTitle: match.roleTitle, reason: match.reason, fromGmail: match.fromGmail, appliedDate: match.appliedDate })) }));
    try { localStorage.setItem(prefix + snapshot.session.userId, JSON.stringify({ userId: snapshot.session.userId, expiresAt: Date.now() + ttl, jobs: summaries })); } catch { /* Storage failure must not fail a successful save. */ }
  },
  invalidate(broadcast = true): void {
    revision++;
    const session = applicationsCache.getSession();
    if (session) try { localStorage.removeItem(prefix + session.userId); if (broadcast) localStorage.setItem(this.changeKey(session.userId), crypto.randomUUID()); } catch { /* Optional cache. */ }
  },
  clearAll(): void {
    revision++; token = null;
    try { const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)); for (const key of keys) if (key?.startsWith(prefix)) localStorage.removeItem(key); } catch { /* In-flight responses are still fenced. */ }
  }
};
