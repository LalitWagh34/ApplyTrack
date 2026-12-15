import type { Application, ApplicationStatus } from './types/application.types.js';
import { sortPipelineApplications, PipelineSort, recruiterFollowUpEligible } from '../kanban/pipelinePresentation.js';

export interface ListFilters { search: string; priority: string | null; status: ApplicationStatus | 'ALL'; sort: PipelineSort; repliedOnly?: boolean; appliedFrom?: number | null; appliedThrough?: number }
export function formatApplicationDate(value: string | null | undefined): string {
  const timestamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Date unavailable';
}
export function applicationAge(value: string, now = Date.now()): string {
  const timestamp = Date.parse(value); if (!Number.isFinite(timestamp)) return 'Date unavailable';
  const days = Math.floor((now - timestamp) / 86400000);
  return days < 0 ? 'Upcoming' : days === 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days}d ago`;
}
export function nextApplicationAction(application: Application, now = Date.now()): { label: string; date: string; overdue: boolean } | null {
  if (['OFFER', 'REJECTED', 'GHOSTED'].includes(application.status)) return null;
  if (application.status === 'OA_TEST' && application.assessmentSubmittedAt) return null;
  if (application.status === 'INTERVIEW' && application.interviewCompletedAt) {
    const date = application.interviewFollowUpAt;
    return date && Number.isFinite(Date.parse(date)) ? { label: 'Interview follow-up', date, overdue: Date.parse(date) <= now } : null;
  }
  const dates: Array<{ label: string; date: string }> = [];
  if (application.stageDueDate && ['OA_TEST', 'INTERVIEW'].includes(application.status)) dates.push({ label: application.status === 'INTERVIEW' ? 'Interview' : 'Assessment', date: application.stageDueDate });
  if (application.nextFollowUpDate && recruiterFollowUpEligible(application)) dates.push({ label: 'Follow-up', date: application.nextFollowUpDate });
  const next = dates.filter(item => Number.isFinite(Date.parse(item.date))).sort((a, b) => Date.parse(a.date) - Date.parse(b.date))[0];
  return next ? { ...next, overdue: Date.parse(next.date) <= now } : null;
}
export function filterApplicationList(applications: Application[], filters: ListFilters): Application[] {
  const query = filters.search.trim().toLowerCase();
  const rows = applications.filter(application => (filters.status === 'ALL' || application.status === filters.status)
    && (!filters.repliedOnly || application.hasReply)
    && (filters.appliedThrough === undefined || Number.isFinite(Date.parse(application.appliedDate)) && Date.parse(application.appliedDate) <= filters.appliedThrough && (filters.appliedFrom === null || filters.appliedFrom === undefined || Date.parse(application.appliedDate) >= filters.appliedFrom))
    && (!filters.priority || application.priority === filters.priority)
    && (!query || [application.companyName, application.roleTitle, application.location || ''].some(value => value.toLowerCase().includes(query))));
  const sorted = sortPipelineApplications(rows, filters.sort === 'deadline' ? 'newest' : filters.sort);
  const deadline = (application: Application) => { const next = nextApplicationAction(application); return next ? Date.parse(next.date) : Infinity; };
  return filters.sort === 'deadline' ? sorted.sort((a, b) => deadline(a) - deadline(b)) : sorted;
}
