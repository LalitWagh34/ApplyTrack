/**
 * Applications Module TypeScript Type Definitions
 */

export type ApplicationStatusType = 
  | 'APPLIED' 
  | 'OA_TEST' 
  | 'INTERVIEW' 
  | 'OFFER' 
  | 'REJECTED' 
  | 'GHOSTED';

export type PriorityType = 'LOW' | 'MEDIUM' | 'HIGH';

export interface CreateApplicationDTO {
  appliedDate?: string | Date;
  companyName: string;
  companyDomain?: string;
  roleTitle: string;
  location?: string;
  salaryRange?: string;
  jobUrl?: string;
  status?: ApplicationStatusType;
  priority?: PriorityType;
  stageDueDate?: string | Date | null;
  notes?: string;
  source?: string;
}

export type InterviewProgress = {
  action: 'complete' | 'undo' | 'follow-up';
  followUpAt?: string | null;
};

export interface UpdateApplicationDTO {
  appliedDate?: string | Date;
  nextFollowUpDate?: string | null;
  expectedVersion?: number;
  assessmentSubmission?: 'submit' | 'undo';
  interviewProgress?: InterviewProgress;
  companyName?: string;
  companyDomain?: string;
  roleTitle?: string;
  location?: string;
  salaryRange?: string;
  jobUrl?: string;
  status?: ApplicationStatusType;
  priority?: PriorityType;
  stageDueDate?: string | Date | null;
  notes?: string;
}

export interface ApplicationFilterQuery {
  status?: ApplicationStatusType;
  search?: string;
  isArchived?: boolean;
}
