import type { Application, ApplicationStatus } from '../applications/types/application.types.js';
import { PIPELINE_STAGES } from '../kanban/pipelinePresentation.js';
import { nextApplicationAction } from '../applications/listPresentation.js';

export type InsightsRange = '7' | '30' | 'all';
export type InsightsMetric = ApplicationStatus | 'ALL' | 'REPLIED';
export interface InsightsCohort { from: number | null; through: number; label: string }
export interface InsightsBucket { from: number; through: number; label: string; count: number; partialLabel: 'Today so far' | 'Through today' | null }
const day = (value: number) => { const result = new Date(value); result.setHours(0, 0, 0, 0); return result; };
const addDays = (value: Date, days: number) => { const result = new Date(value); result.setDate(result.getDate() + days); return result; };
const dayLabel = (value: number, includeYear: boolean) => new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(includeYear ? { year: 'numeric' as const } : {}) });
const calendarDay = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());

/** Statistics use an application-date cohort, including today and excluding future/invalid dates. */
export function getInsights(applications: Application[], range: InsightsRange, now = Date.now()) {
  const from = range === 'all' ? null : addDays(day(now), -(Number(range) - 1)).getTime();
  const cohort: InsightsCohort = { from, through: now, label: range === 'all' ? 'All time' : `Last ${range} days` };
  const rows = applications.filter(application => { const date = Date.parse(application.appliedDate); return Number.isFinite(date) && date <= now && (from === null || date >= from); });
  const excludedDates = applications.filter(application => !Number.isFinite(Date.parse(application.appliedDate)) || Date.parse(application.appliedDate) > now).length;
  const statuses = PIPELINE_STAGES.map(stage => ({ ...stage, count: rows.filter(application => application.status === stage.id).length }));
  const replies = rows.filter(application => application.hasReply).length;
  const interviews = rows.filter(application => application.status === 'INTERVIEW').length;
  const offers = rows.filter(application => application.status === 'OFFER').length;
  const firstDate = from ?? (rows.length ? Math.min(...rows.map(application => Date.parse(application.appliedDate))) : day(now).getTime());
  const start = day(firstDate); const days = Math.max(1, Math.round((calendarDay(day(now)) - calendarDay(start)) / 86400000) + 1);
  const numberOfBuckets = range === '7' ? 7 : Math.min(6, days);
  const buckets: InsightsBucket[] = Array.from({ length: numberOfBuckets }, (_, index) => {
    const from = addDays(start, Math.floor(index * days / numberOfBuckets)).getTime();
    const through = Math.min(addDays(start, Math.floor((index + 1) * days / numberOfBuckets)).getTime() - 1, now);
    const sameDay = day(from).getTime() === day(through).getTime();
    const includeYear = new Date(from).getFullYear() !== new Date(now).getFullYear() || new Date(through).getFullYear() !== new Date(now).getFullYear();
    const label = sameDay ? dayLabel(from, includeYear) : `${dayLabel(from, includeYear)} – ${dayLabel(through, includeYear)}`;
    return { from, through, label, partialLabel: through === now ? sameDay ? 'Today so far' : 'Through today' : null,
      count: rows.filter(application => { const value = Date.parse(application.appliedDate); return value >= from && value <= through; }).length };
  });
  return { cohort, rows, excludedDates, statuses, replies, interviews, offers, buckets, total: rows.length, replyRate: rows.length ? Math.round(replies / rows.length * 100) : null };
}

export function getInsightsActions(applications: Application[], now = Date.now()) {
  const end = addDays(day(now), 7).getTime();
  const actions = applications.flatMap(application => { const next = nextApplicationAction(application, now); return next && Date.parse(next.date) < end ? [{ application, ...next }] : []; })
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || a.application.companyName.localeCompare(b.application.companyName) || a.application.id.localeCompare(b.application.id));
  const dueFollowUps = applications.filter(application => application.status !== 'OFFER' && application.status !== 'REJECTED' && !application.hasReply && !application.assessmentSubmittedAt && !application.interviewCompletedAt && application.nextFollowUpDate && Date.parse(application.nextFollowUpDate) <= now).length;
  return { actions: actions.slice(0, 3), total: actions.length, dueFollowUps };
}

export function actionTiming(date: string, now = Date.now()): string {
  const value = Date.parse(date);
  if (!Number.isFinite(value)) return 'Date unavailable';
  const today = day(value).getTime() === day(now).getTime();
  return value <= now ? today ? 'Due today' : 'Overdue' : today ? 'Later today' : 'Upcoming';
}
