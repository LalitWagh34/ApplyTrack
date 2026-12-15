import type { Application, ApplicationStatus } from '../applications/types/application.types.js';

export type PipelineSort = 'newest' | 'oldest' | 'company' | 'deadline';
export function recruiterFollowUpEligible(application: Application): boolean {
  if (['OFFER', 'REJECTED', 'GHOSTED'].includes(application.status) || application.assessmentSubmittedAt || application.interviewCompletedAt) return false;
  return !application.hasReply || Boolean(application.lastInboundDate && application.nextFollowUpDate
    && Date.parse(application.nextFollowUpDate) > Date.parse(application.lastInboundDate));
}
export const PIPELINE_STAGES: Array<{ id: ApplicationStatus; title: string; colorVar: string }> = [
  { id: 'APPLIED', title: 'Applied', colorVar: 'var(--stage-applied)' },
  { id: 'OA_TEST', title: 'Assessment', colorVar: 'var(--stage-oa)' },
  { id: 'INTERVIEW', title: 'Interview', colorVar: 'var(--stage-interview)' },
  { id: 'OFFER', title: 'Offer', colorVar: 'var(--stage-offer)' },
  { id: 'REJECTED', title: 'Rejected', colorVar: 'var(--stage-rejected)' },
  { id: 'GHOSTED', title: 'Ghosted', colorVar: 'var(--stage-ghosted)' }
];

function timestamp(value: string | null | undefined, fallback: number): number {
  const result = value ? Date.parse(value) : NaN;
  return Number.isFinite(result) ? result : fallback;
}

export function sortPipelineApplications(applications: Application[], sort: PipelineSort): Application[] {
  return [...applications].sort((a, b) => {
    const company = a.companyName.localeCompare(b.companyName, undefined, { sensitivity: 'base' });
    const newest = timestamp(b.appliedDate, -Infinity) - timestamp(a.appliedDate, -Infinity);
    if (sort === 'company') return company || newest || a.id.localeCompare(b.id);
    if (sort === 'oldest') return timestamp(a.appliedDate, Infinity) - timestamp(b.appliedDate, Infinity) || company || a.id.localeCompare(b.id);
    if (sort === 'deadline') {
      const deadline = (application: Application) => ['OFFER', 'REJECTED', 'GHOSTED'].includes(application.status) ? null : application.interviewCompletedAt ? application.interviewFollowUpAt : application.assessmentSubmittedAt ? null : application.stageDueDate;
      return timestamp(deadline(a), Infinity) - timestamp(deadline(b), Infinity) || newest || company || a.id.localeCompare(b.id);
    }
    return newest || company || a.id.localeCompare(b.id);
  });
}
