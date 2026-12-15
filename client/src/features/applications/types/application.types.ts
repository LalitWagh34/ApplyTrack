/**
 * Client Application TypeScript Type Definitions
 */

export type ApplicationStatus = 'APPLIED' | 'OA_TEST' | 'INTERVIEW' | 'OFFER' | 'REJECTED' | 'GHOSTED';
export type PriorityLevel = 'LOW' | 'MEDIUM' | 'HIGH';
export type InterviewProgress = { action: 'complete' | 'undo' | 'follow-up'; followUpAt?: string | null };

export interface TimelineEvent {
  id: string;
  eventType: string;
  description: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface Application {
  id: string;
  version?: number;
  companyName: string;
  companyDomain?: string | null;
  roleTitle: string;
  location?: string | null;
  salaryRange?: string | null;
  jobUrl?: string | null;
  source?: string | null;
  status: ApplicationStatus;
  priority: PriorityLevel;
  appliedDate: string;
  stageDueDate?: string | null;
  assessmentSubmittedAt?: string | null;
  interviewCompletedAt?: string | null;
  interviewFollowUpAt?: string | null;
  nextFollowUpDate?: string | null;
  followUpCount: number;
  hasReply: boolean;
  gmailThreadId?: string | null;
  emailThreads?: Array<{ threadId: string; createdAt: string }>;
  lastInboundDate?: string | null;
  notes?: string | null;
  timeline?: TimelineEvent[];
}

export interface ApplicationListResult {
  applications: Application[];
  totalCount: number;
}
