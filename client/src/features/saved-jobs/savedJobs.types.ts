import type { PriorityLevel } from '../applications/types/application.types.js';

export interface SavedJobMatch {
  id: string; kind: 'saved' | 'application'; companyName: string; roleTitle: string;
  reason: 'url' | 'company-role' | 'company'; fromGmail?: boolean; appliedDate?: string;
}
export interface SavedJobSummary {
  id: string; companyName: string; roleTitle: string; jobUrl: string | null; location: string | null;
  salaryRange: string | null; priority: PriorityLevel; deadline: string | null;
  applicationId: string | null; appliedAt: string | null; createdAt: string; updatedAt: string;
  applicationUnavailable?: boolean;
  matches?: SavedJobMatch[];
}
export interface SavedJob extends SavedJobSummary { jobDescription: string | null; notes: string | null }
export interface SavedJobInput {
  companyName: string; roleTitle: string; jobUrl?: string | null; location?: string | null;
  salaryRange?: string | null; jobDescription?: string | null; notes?: string | null;
  priority?: PriorityLevel; deadline?: string | null; allowDuplicate?: boolean;
}
export function isSavedJobMatch(value: unknown): value is SavedJobMatch {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === 'string' && typeof item.companyName === 'string' && typeof item.roleTitle === 'string'
    && (item.kind === 'saved' || item.kind === 'application') && (item.reason === 'url' || item.reason === 'company-role' || item.reason === 'company')
    && (item.appliedDate === undefined || typeof item.appliedDate === 'string' && Number.isFinite(Date.parse(item.appliedDate)));
}
export function safeSavedJobUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.toString() : null; } catch { return null; }
}
export function isSavedJobSummary(value: unknown): value is SavedJobSummary {
  if (!value || typeof value !== 'object') return false;
  const job = value as Record<string, unknown>;
  return ['id', 'companyName', 'roleTitle', 'createdAt', 'updatedAt'].every(key => typeof job[key] === 'string')
    && ['LOW', 'MEDIUM', 'HIGH'].includes(String(job.priority))
    && ['jobUrl', 'location', 'salaryRange', 'deadline', 'applicationId', 'appliedAt'].every(key => job[key] === null || typeof job[key] === 'string')
    && (job.jobUrl === null || safeSavedJobUrl(job.jobUrl) !== null)
    && (job.applicationUnavailable === undefined || typeof job.applicationUnavailable === 'boolean')
    && [job.createdAt, job.updatedAt, job.deadline, job.appliedAt].every(date => date === null || typeof date === 'string' && Number.isFinite(Date.parse(date)))
    && (job.matches === undefined || Array.isArray(job.matches) && job.matches.every(isSavedJobMatch));
}
