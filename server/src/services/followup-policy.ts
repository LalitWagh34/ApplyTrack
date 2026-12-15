import type { Prisma } from '@applytrack/database';

export const closedApplicationStatuses = ['OFFER', 'REJECTED', 'GHOSTED'];
export const isClosedApplicationStatus = (status: string): boolean => closedApplicationStatuses.includes(status);

interface FollowUpState {
  status: string;
  hasReply: boolean;
  assessmentSubmittedAt?: Date | null;
  interviewCompletedAt?: Date | null;
  nextFollowUpDate?: Date | null;
  lastInboundDate?: Date | null;
}

export function recruiterFollowUpEligible(application: FollowUpState): boolean {
  if (isClosedApplicationStatus(application.status) || application.assessmentSubmittedAt || application.interviewCompletedAt) return false;
  if (!application.hasReply) return true;
  // A new reply clears nextFollowUpDate. A later explicit schedule can follow
  // an older reply without discarding the historical hasReply flag.
  return Boolean(application.lastInboundDate && application.nextFollowUpDate
    && application.nextFollowUpDate.getTime() > application.lastInboundDate.getTime());
}

export function pendingRecruiterFollowUps(now: Date): Prisma.ApplicationWhereInput {
  return { isArchived: false, assessmentSubmittedAt: null, interviewCompletedAt: null,
    nextFollowUpDate: { lte: now }, status: { notIn: ['OFFER', 'REJECTED', 'GHOSTED'] } };
}
