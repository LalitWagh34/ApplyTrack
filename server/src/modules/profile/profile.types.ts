/**
 * Profile Module Type Definitions
 * Lightweight user context and AI Ghostwriter resume preferences
 */

export interface UserPreferences {
  targetRole?: string;
  topSkills?: string[];
  portfolioLink?: string;
  topProjects?: string[];
  followUpCadenceDays?: number;
  notificationsEnabled?: boolean;
  onboardingCompleted?: boolean;
}

export interface ProfileResponse {
  id: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  hasGoogleLinked: boolean;
  gmailNeedsReconnect?: boolean;
  googleWatchExpiry: Date | null;
  gmailLastSyncAt?: Date | null;
  gmailSyncMode?: 'activity' | 'push';
  hasGithubLinked: boolean;
  preferences: UserPreferences;
}

export interface ParseResumeRequest {
  ai?: import('../../services/ai-provider.service.js').AiOptions;
  fileBase64: string;
  fileName?: string;
}

export interface UpdateProfileRequest {
  fullName?: string;
  avatarUrl?: string | null;
  targetRole?: string;
  topSkills?: string[];
  portfolioLink?: string;
  topProjects?: string[];
  followUpCadenceDays?: number;
  notificationsEnabled?: boolean;
  onboardingCompleted?: true;
}
