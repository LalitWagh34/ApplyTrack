import React, { useEffect, useRef, useState } from 'react';
import type { User } from '../auth/types/auth.types.js';
import { applicationsCache } from '../applications/cache/applicationsCache.js';
import { profileApi } from '../profile/api/profileApi.js';
import { OnboardingTour } from './OnboardingTour.js';
import { hasLocalTourCompletion, rememberTourCompletion, shouldIntroduceWorkspace, TourDestination } from './onboardingState.js';

interface OnboardingGuideProps {
  user: User;
  ready: boolean;
  afterLogin: boolean;
  openRequest: number;
  onAutomaticHandled: () => void;
  onCompleted: (userId: string) => void;
  onNavigate: (destination: TourDestination) => void;
}

/** Local completion avoids repeat prompts offline; the profile syncs it across devices. */
export async function saveTourCompletion(user: User, onCompleted: (userId: string) => void): Promise<void> {
  const session = applicationsCache.getSession();
  if (!session || session.userId !== user.id) return;
  rememberTourCompletion(user.id);
  onCompleted(user.id);
  if (user.preferences?.onboardingCompleted === true) return;
  try {
    await profileApi.updateProfile({ onboardingCompleted: true });
    if (applicationsCache.isSameSession(session)) onCompleted(user.id);
  } catch {
    // Retain the local choice and retry once after the next genuine sign-in.
  }
}

export function OnboardingGuide({ user, ready, afterLogin, openRequest, onAutomaticHandled, onCompleted, onNavigate }: OnboardingGuideProps) {
  const [open, setOpen] = useState(false);
  const automaticHandled = useRef(false);
  const previousRequest = useRef(openRequest);

  useEffect(() => {
    if (!ready || !afterLogin || automaticHandled.current || applicationsCache.getSession()?.userId !== user.id) return;
    automaticHandled.current = true;
    onAutomaticHandled();
    if (shouldIntroduceWorkspace(user, afterLogin, ready)) setOpen(true);
    else if (hasLocalTourCompletion(user.id) && user.preferences?.onboardingCompleted !== true) {
      void saveTourCompletion(user, onCompleted);
    }
  }, [user, ready, afterLogin, onAutomaticHandled, onCompleted]);

  useEffect(() => {
    if (previousRequest.current === openRequest || !ready) return;
    previousRequest.current = openRequest;
    if (applicationsCache.getSession()?.userId === user.id) setOpen(true);
  }, [openRequest, ready, user.id]);

  const finish = (destination?: TourDestination) => {
    const session = applicationsCache.getSession();
    setOpen(false);
    if (!session || session.userId !== user.id) return;
    void saveTourCompletion(user, onCompleted);
    if (destination && applicationsCache.isSameSession(session)) onNavigate(destination);
  };

  return open && ready && applicationsCache.getSession()?.userId === user.id
    ? <OnboardingTour gmailConnected={Boolean(user.hasGoogleLinked)} onDismiss={() => finish()} onNavigate={finish} />
    : null;
}
