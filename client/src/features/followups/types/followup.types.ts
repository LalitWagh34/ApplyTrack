/**
 * Client Follow-Ups TypeScript Type Definitions
 */

export interface PendingFollowUp {
  version?: number;
  id?: string;
  applicationId: string;
  companyName: string;
  roleTitle: string;
  appliedDate: string;
  nextFollowUpDate?: string | null;
  followUpCount: number;
  gmailThreadId?: string | null;
}

export interface FollowUpDraft {
  subject: string;
  body: string;
  threadId: string;
  isAiGenerated?: boolean;
  aiNotice?: string;
}

