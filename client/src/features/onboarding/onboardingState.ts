import type { User } from '../auth/types/auth.types.js';

const completionKey = (userId: string) => `applytrack_onboarding_completed_${encodeURIComponent(userId)}`;

export function hasLocalTourCompletion(userId: string): boolean {
  try { return localStorage.getItem(completionKey(userId)) === 'true'; }
  catch { return false; }
}

export function rememberTourCompletion(userId: string): void {
  try { localStorage.setItem(completionKey(userId), 'true'); }
  catch { /* The profile preference remains the cross-device source of truth. */ }
}

export function shouldIntroduceWorkspace(user: User, afterLogin: boolean, ready: boolean): boolean {
  return afterLogin && ready && !user.hasGoogleLinked && !user.deletionReady && !user.accountDeletionPending
    && user.preferences?.onboardingCompleted !== true && !hasLocalTourCompletion(user.id);
}

export type TourDestination = 'saved' | 'board' | 'connections' | 'radar' | 'analytics';
export interface TourStep {
  id: string;
  title: string;
  description: string;
  image: string;
  imageSet: string;
  note: string;
  locations: string[];
  action: string;
  destination: TourDestination;
}

export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: 'saved', title: 'Keep good opportunities close.',
    description: 'Save a job link, its description, and the details that caught your eye. Come back when you are ready to apply.',
    image: '/landing/saved-opportunities-sketch-640.png', imageSet: '/landing/saved-opportunities-sketch-320.png 320w, /landing/saved-opportunities-sketch-640.png 640w', note: 'a good one for later',
    locations: ['Saved Jobs'], action: 'Open Saved Jobs', destination: 'saved'
  },
  {
    id: 'pipeline', title: 'Give every application a place.',
    description: 'Track stages, dates, and notes in your Pipeline. When marking a saved job as applied, review existing matches and choose whether to link one.',
    image: '/landing/job-search-sketch-480.png', imageSet: '/landing/job-search-sketch-480.png 480w, /landing/job-search-sketch-960.png 960w', note: 'one opportunity, one place',
    locations: ['Pipeline', 'Saved Jobs → Mark as applied'], action: 'Open Pipeline', destination: 'board'
  },
  {
    id: 'gmail', title: 'Keep your applications connected.',
    description: 'Connect Gmail to find application emails and track replies. Manual Sync checks your mailbox when you choose Sync Gmail. Connecting is optional.',
    image: '/landing/thoughtful-followup-sketch-640.png', imageSet: '/landing/thoughtful-followup-sketch-320.png 320w, /landing/thoughtful-followup-sketch-640.png 640w', note: 'connect when you are ready',
    locations: ['Profile → Connections → Connect Gmail', 'Top bar → Sync Gmail'], action: 'Connect Gmail', destination: 'connections'
  },
  {
    id: 'followups', title: 'Take the next small step.',
    description: 'Find due reminders and prepare a follow-up draft. You review and send every email. Visit Insights to see your progress and explore your applications.',
    image: '/landing/thoughtful-followup-sketch-640.png', imageSet: '/landing/thoughtful-followup-sketch-320.png 320w, /landing/thoughtful-followup-sketch-640.png 640w', note: 'a little nudge forward',
    locations: ['Follow-ups → Prepare draft', 'Insights → Select a bar'], action: 'Open Follow-ups', destination: 'radar'
  }
];
