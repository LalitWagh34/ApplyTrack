/**
 * Client Auth TypeScript Type Definitions
 */

export interface User {
  id: string;
  email: string;
  fullName?: string | null;
  avatarUrl?: string | null;
  hasGoogleLinked?: boolean;
  gmailNeedsReconnect?: boolean;
  googleWatchExpiry?: string | null;
  gmailLastSyncAt?: string | null;
  gmailSyncMode?: 'activity' | 'push';
  gmailReviewCount?: number;
  accountDeletionPending?: boolean;
  deletionReady?: boolean;
  hasGithubLinked?: boolean;
  googleId?: string | null;
  githubId?: string | null;
  preferences?: {
    targetRole?: string;
    topSkills?: string[];
    portfolioLink?: string;
    topProjects?: string[];
    followUpCadenceDays?: number;
    notificationsEnabled?: boolean;
    onboardingCompleted?: boolean;
  };
}

export interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
}

export interface GmailConnectionResult {
  userId: string;
  connected: boolean;
  message: string;
}
