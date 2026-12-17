/**
 * ApplyTrack - Root React Application
 * Linear / Meta + Cal AI Hybrid Desktop Workspace
 * Warm ivory and charcoal themes with restrained teal accents.
 */
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ThemeProvider } from './context/ThemeContext.js';
import { Sidebar, ActiveNavView } from './components/Sidebar.js';
import { Navbar } from './components/Navbar.js';
import { GmailSyncFeedback, GmailSyncFeedbackState, formatGmailSyncMessage } from './components/GmailSyncFeedback.js';
import { GmailReviewPanel } from './features/applications/components/GmailReviewPanel.js';
import { gmailReviewApi } from './features/applications/sync/gmailReviewApi.js';
import { MobileBottomNav } from './components/MobileBottomNav.js';
import { WorkspaceLoading, WorkspaceLoadError } from './components/ui/WorkspaceLoading.js';
import { SavedJobsPage } from './features/saved-jobs/SavedJobsPage.js';
import { ShareOpportunityChoice } from './features/saved-jobs/ShareOpportunityChoice.js';
import { shareCapture, SharedOpportunity } from './features/saved-jobs/shareCapture.js';
import { parseSharedJob } from './features/saved-jobs/jobCapture.js';
import type { SavedJobInput } from './features/saved-jobs/savedJobs.types.js';

import { KanbanBoard } from './features/kanban/components/KanbanBoard.js';
import { PipelineToolbar } from './features/kanban/components/PipelineToolbar.js';
import { recruiterFollowUpEligible, type PipelineSort } from './features/kanban/pipelinePresentation.js';
import { ApplicationsListView } from './features/applications/components/ApplicationsListView.js';
import { ApplicationsListToolbar } from './features/applications/components/ApplicationsListToolbar.js';
import { filterApplicationList } from './features/applications/listPresentation.js';
import { AnalyticsView } from './features/analytics/components/AnalyticsView.js';
import type { InsightsCohort, InsightsMetric, InsightsRange } from './features/analytics/insightsPresentation.js';
import { FollowUpRadarView } from './features/followups/components/FollowUpRadarView.js';

import { DraftModal } from './features/followups/components/DraftModal.js';
import { ApplicationModal } from './features/applications/components/ApplicationModal.js';
import { AddApplicationModal, AddApplicationModalInitialData } from './features/applications/components/AddApplicationModal.js';
import { LoginModal } from './features/auth/components/LoginModal.js';
import { ProfilePopover } from './features/profile/components/ProfilePopover.js';
import { PrivacyPolicyPage } from './pages/PrivacyPolicyPage.js';
import { TermsOfServicePage } from './pages/TermsOfServicePage.js';
import { LandingPage } from './pages/LandingPage.js';
import { shouldShowLanding } from './features/landing/landingRouting.js';
import { OnboardingGuide } from './features/onboarding/OnboardingGuide.js';
import type { TourDestination } from './features/onboarding/onboardingState.js';

import { applicationsApi, ApplicationConflictError } from './features/applications/api/applicationsApi.js';
import { followupsApi } from './features/followups/api/followupsApi.js';
import { authApi, getCachedSessionUser } from './features/auth/api/authApi.js';
import { applicationsCache } from './features/applications/cache/applicationsCache.js';
import { subscribeToActivitySync } from './features/applications/sync/activityGmailSync.js';

import { Application, ApplicationStatus, type InterviewProgress } from './features/applications/types/application.types.js';
import { PendingFollowUp } from './features/followups/types/followup.types.js';
import { User, GmailConnectionResult } from './features/auth/types/auth.types.js';

export function AppContent() {
  const loginParams = new URLSearchParams(window.location.search);
  const returningFromLogin = loginParams.has('auth_code') || loginParams.has('token');
  const introduceAfterLogin = useRef(returningFromLogin && !loginParams.has('account_action'));
  const [tourOpenRequest, setTourOpenRequest] = useState(0);
  const [applications, setApplications] = useState<Application[]>(() => {
    return returningFromLogin ? [] : applicationsCache.read()?.applications ?? [];
  });
  const applicationOwner = useRef(applicationsCache.getSession()?.userId ?? null);
  const [pendingFollowUps, setPendingFollowUps] = useState<PendingFollowUp[]>([]);
  const [followupsLoading, setFollowupsLoading] = useState(() => Boolean(localStorage.getItem('applytrack_token')));
  const [followupsError, setFollowupsError] = useState<string | null>(null);
  const [followupsSearch, setFollowupsSearch] = useState('');
  const followupsRevision = useRef(0);
  const snoozingFollowUps = useRef(new Set<string>());
  const [activeView, setActiveView] = useState<ActiveNavView>(() => new URLSearchParams(window.location.search).get('view') === 'saved' ? 'saved' : 'board');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPriority, setSelectedPriority] = useState<string | null>(null);
  const [pipelineSort, setPipelineSort] = useState<PipelineSort>('newest');
  const [listStatus, setListStatus] = useState<ApplicationStatus | 'ALL'>('ALL');
  const [listSort, setListSort] = useState<PipelineSort>('newest');
  const [isListArchiving, setIsListArchiving] = useState(false);
  const [insightsRange, setInsightsRange] = useState<InsightsRange>('all');
  const [listCohort, setListCohort] = useState<(InsightsCohort & { repliedOnly: boolean }) | null>(null);
  const [insightsRead, setInsightsRead] = useState<ReturnType<typeof applicationsApi.getListReadState>>(null);
  const [insightsRefreshing, setInsightsRefreshing] = useState(false);
  const [mobileBoardStage, setMobileBoardStage] = useState<ApplicationStatus | 'ALL'>('ALL');
  const [boardError, setBoardError] = useState<string | null>(null);
  const pendingStageChanges = useRef(new Set<string>());
  const [assessmentError, setAssessmentError] = useState<string | null>(null);
  const [selectedApp, setSelectedApp] = useState<Application | null>(null);
  const [reopenRequest, setReopenRequest] = useState<{ id: string; status: ApplicationStatus } | null>(null);
  const [isNewModalOpen, setIsNewModalOpen] = useState(false);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [profileInitialSection, setProfileInitialSection] = useState<'personal' | 'connections'>('personal');
  const [gmailConnectionResult, setGmailConnectionResult] = useState<GmailConnectionResult | null>(null);
  const [connectingGmailOwner, setConnectingGmailOwner] = useState<string | null>(null);
  const [isProfilePage, setIsProfilePage] = useState(() =>
    window.location.pathname.toLowerCase().replace(/\/+$/, '') === '/profile'
  );
  const profileReturnScroll = useRef(0);
  const profileHasUnsaved = useRef(false);
  const [shareInitialData, setShareInitialData] = useState<AddApplicationModalInitialData | null>(null);
  const [isShareChoiceOpen, setIsShareChoiceOpen] = useState(false);
  const [sharedSavedJob, setSharedSavedJob] = useState<SavedJobInput | null>(null);
  const [user, setUser] = useState<User | null>(() => returningFromLogin ? null : getCachedSessionUser());
  useEffect(() => { setMobileBoardStage('ALL'); setBoardError(null); setListStatus('ALL'); setListSort('newest'); setIsListArchiving(false); setInsightsRange('all'); setListCohort(null); if (!user) { setInsightsRead(null); setInsightsRefreshing(false); } }, [user?.id]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastManualSyncAt, setLastManualSyncAt] = useState<string | null>(null);
  const [gmailSyncError, setGmailSyncError] = useState<string | null>(null);
  const [gmailSyncFeedback, setGmailSyncFeedback] = useState<GmailSyncFeedbackState | null>(null);
  const dismissSyncFeedback = useCallback(() => setGmailSyncFeedback(null), []);
  const [gmailReviewOwner, setGmailReviewOwner] = useState<string | null>(null);
  useEffect(() => { setGmailReviewOwner(null); gmailReviewApi.clearCache(); return () => gmailReviewApi.clearCache(); }, [user?.id]);
  const [accountDeletedMessage, setAccountDeletedMessage] = useState<string | null>(null);
  const [gmailWatchWarning, setGmailWatchWarning] = useState<string | null>(null);
  const [authExchanging, setAuthExchanging] = useState(returningFromLogin);
  const [workspaceLoading, setWorkspaceLoading] = useState(() => Boolean(localStorage.getItem('applytrack_token') && !applicationsCache.read()));
  const [workspaceError, setWorkspaceError] = useState(false);
  const loadSequence = useRef(0);

  const openProfile = useCallback(() => {
    setProfileInitialSection('personal');
    if (window.matchMedia('(max-width: 768px)').matches) {
      const historyState = window.history.state as Record<string, unknown> | null;
      profileReturnScroll.current = window.scrollY;
      window.history.pushState({ ...historyState, applyTrackProfile: true }, '', '/profile');
      setIsProfileOpen(false);
      setIsProfilePage(true);
      window.scrollTo(0, 0);
    } else {
      setIsProfileOpen(true);
    }
  }, []);

  const openConnections = useCallback(() => {
    openProfile();
    setProfileInitialSection('connections');
  }, [openProfile]);

  const completeIntroduction = useCallback((ownerId: string) => {
    if (applicationsCache.getSession()?.userId !== ownerId) return;
    setUser(previous => previous?.id === ownerId ? { ...previous, preferences: { ...previous.preferences, onboardingCompleted: true } } : previous);
  }, []);
  const navigateFromTour = (destination: TourDestination) => {
    if (destination === 'connections') openConnections();
    else { setSearchQuery(''); setSelectedPriority(null); setActiveView(destination); }
  };

  const connectGmail = async () => {
    const session = applicationsCache.getSession();
    if (!session || session.userId !== user?.id || connectingGmailOwner === session.userId) return;
    setConnectingGmailOwner(session.userId);
    setGmailConnectionResult(null);
    try {
      const url = await authApi.startGmailConnection();
      if (applicationsCache.isSameSession(session)) window.location.assign(url);
    } catch (error: unknown) {
      if (applicationsCache.isSameSession(session)) setGmailConnectionResult({ userId: session.userId, connected: false,
        message: error instanceof Error ? error.message : 'Unable to start Gmail connection. Please retry.' });
    } finally { setConnectingGmailOwner(null); }
  };

  const closeProfilePage = useCallback(() => {
    const historyState = window.history.state as { applyTrackProfile?: boolean } | null;
    if (historyState?.applyTrackProfile === true) {
      window.history.back();
    } else {
      // A direct visit or refresh must have a useful Back destination too.
      window.history.replaceState(historyState, '', '/');
      setIsProfilePage(false);
      window.scrollTo(0, 0);
    }
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      const profilePage = window.location.pathname.toLowerCase().replace(/\/+$/, '') === '/profile';
      if (!profilePage && profileHasUnsaved.current && !window.confirm('Discard unsaved profile or AI settings changes?')) {
        window.history.pushState({ applyTrackProfile: true }, '', '/profile');
        return;
      }
      profileHasUnsaved.current = false;
      setIsProfilePage(profilePage);
      setIsProfileOpen(false);
      window.requestAnimationFrame(() => {
        window.scrollTo(0, profilePage ? 0 : profileReturnScroll.current);
      });
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (!user) {
      setLastManualSyncAt(null);
      return;
    }

    setLastManualSyncAt(user.gmailLastSyncAt || localStorage.getItem(`applytrack_gmail_manual_sync_${user.id}`));
  }, [user?.id, user?.gmailLastSyncAt]);

  // Draft Modal state
  const [draftModalData, setDraftModalData] = useState<{
    isOpen: boolean;
    appId: string;
    company: string;
    role: string;
    followUpCount: number;
    threadId: string;
  }>({
    isOpen: false,
    appId: '',
    company: '',
    role: '',
    followUpCount: 0,
    threadId: ''
  });

  useEffect(() => {
    // Application details from the previous account must not survive a switch.
    setFollowupsSearch('');
    setSelectedApp(null);
    setReopenRequest(null);
    setGmailSyncFeedback(null);
    setGmailSyncError(null);
    setDraftModalData(previous => ({ ...previous, isOpen: false }));
  }, [user?.id]);

  // Fetch applications & user profile from backend
  const fetchData = useCallback(async () => {
    const loadId = ++loadSequence.current;
    const token = localStorage.getItem('applytrack_token');
    const session = applicationsCache.getSession();
    if (!token) {
      setFollowupsLoading(false);
      setFollowupsError(null);
      setInsightsRefreshing(false);
      setInsightsRead(null);
      setWorkspaceLoading(false);
      setWorkspaceError(false);
      setUser(null);
      setApplications([]);
      setPendingFollowUps([]);
      return;
    }

    setFollowupsLoading(true);
    setFollowupsError(null);
    let followupsResolved = false;
    const followupsVersion = followupsRevision.current;
    setInsightsRefreshing(true);
    setInsightsRead(applicationsApi.getListReadState());
    if (!applicationsCache.read()) setWorkspaceLoading(true);
    setWorkspaceError(false);
    try {
      const currentUser = await authApi.getMe();
      if (localStorage.getItem('applytrack_token') !== token) {
        if (!localStorage.getItem('applytrack_token')) {
          setUser(null);
          setApplications([]);
          setPendingFollowUps([]);
        }
        return;
      }
      if (currentUser && currentUser.id === session?.userId && applicationsCache.isSameSession(session)) {
        if (applicationOwner.current !== currentUser.id) {
          applicationOwner.current = currentUser.id;
          setApplications(applicationsCache.read()?.applications ?? []);
          setPendingFollowUps([]);
        }
        setUser(currentUser);
        if (currentUser.accountDeletionPending) {
          setApplications([]); setPendingFollowUps([]); setIsProfilePage(true);
          return;
        }
        if (currentUser.gmailSyncMode === 'activity') setGmailWatchWarning(null);
        const [appsRes, followupsRes] = await Promise.allSettled([
          applicationsApi.list(),
          followupsApi.getPending()
        ]);
        if (!applicationsCache.isSameSession(session)) return;
        const listRead = applicationsApi.getListReadState();
        setInsightsRead(appsRes.status === 'fulfilled' ? listRead : { source: 'cache', verifiedAt: listRead?.verifiedAt || null, failedRefresh: true });
        if (appsRes.status === 'fulfilled' && appsRes.value?.applications) {
          setApplications(appsRes.value.applications);
        } else if (!applicationsCache.read()) {
          setWorkspaceError(true);
        }
        if (loadId === loadSequence.current) {
          followupsResolved = followupsRes.status === 'fulfilled';
          if (followupsRes.status === 'fulfilled' && followupsVersion === followupsRevision.current) setPendingFollowUps(followupsRes.value);
        }
      } else {
        if (localStorage.getItem('applytrack_token') === token && !currentUser) setWorkspaceError(true);
        // Only reset if token was removed due to 401 Unauthorized
        if (!localStorage.getItem('applytrack_token')) {
          setUser(null);
          setApplications([]);
          setPendingFollowUps([]);
        }
      }
    } catch {
      if (localStorage.getItem('applytrack_token') === token && !applicationsCache.read()) setWorkspaceError(true);
      // On temporary network drop or Render cold-start, keep cached user session
      if (!localStorage.getItem('applytrack_token')) {
        setUser(null);
        setApplications([]);
        setPendingFollowUps([]);
      }
    } finally {
      if (loadId === loadSequence.current && localStorage.getItem('applytrack_token') === token) {
        setWorkspaceLoading(false); setInsightsRefreshing(false); setFollowupsLoading(false);
        if (!followupsResolved) setFollowupsError('Unable to refresh follow-ups. Please try again.');
      }
    }
  }, []);

  const syncInFlight = useRef<ReturnType<typeof applicationsCache.getSession>>(null);
  const handleSyncGmail = useCallback(async (trigger: 'manual' | 'auto' = 'manual') => {
    const session = applicationsCache.getSession();
    if (!session || session.userId !== user?.id) return;
    if (syncInFlight.current && applicationsCache.isSameSession(syncInFlight.current)) return;
    const cooldownKey = 'applytrack_gmail_auto_after_' + session.userId;
    if (trigger === 'auto') {
      try {
        const next = Number(localStorage.getItem(cooldownKey));
        if (Number.isFinite(next) && next > Date.now() && next <= Date.now() + 16 * 60_000) return;
      } catch { /* Backend enforces the cooldown. */ }
    }
    syncInFlight.current = session;
    setIsSyncing(true);
    setGmailSyncError(null);
    if (trigger === 'manual') setGmailSyncFeedback({ kind: 'progress', message: 'Looking for updates…' });
    try {
      const result = await applicationsApi.syncGmail(trigger);
      if (!applicationsCache.isSameSession(session)) return;
      if (result.reason === 'busy') {
        if (trigger === 'manual') setGmailSyncFeedback({ kind: 'busy', message: 'Please wait a moment.' });
        return;
      }
      if (result.nextAutoSyncAt) {
        const next = Date.parse(result.nextAutoSyncAt);
        if (Number.isFinite(next)) try { localStorage.setItem(cooldownKey, String(next)); } catch { /* Optional browser hint. */ }
      }
      if (result.completedAt) {
        setLastManualSyncAt(result.completedAt);
        try { localStorage.setItem('applytrack_gmail_manual_sync_' + session.userId, result.completedAt); } catch { /* Keep the live result. */ }
      }
      if (!result.skipped) {
        await fetchData();
        if (applicationsCache.isSameSession(session)) window.dispatchEvent(new Event('applytrack-applications-changed'));
        if (applicationsCache.isSameSession(session)) setGmailSyncFeedback({ kind: result.partial || result.hasMore ? 'partial' : result.needsReview ? 'review' : 'success', message: formatGmailSyncMessage(result), needsReview: result.needsReview });
      } else if (trigger === 'manual') {
        setGmailSyncFeedback({ kind: result.partial || result.hasMore ? 'partial' : result.needsReview ? 'review' : 'success', message: formatGmailSyncMessage(result), needsReview: result.needsReview });
      }
    } catch (error: unknown) {
      if (!applicationsCache.isSameSession(session)) return;
      setGmailSyncError(error instanceof Error ? error.message : 'Unable to sync Gmail right now.');
      setGmailSyncFeedback({ kind: 'error', message: error instanceof Error ? error.message : 'Unable to sync Gmail right now.' });
      if (trigger === 'auto') try { localStorage.setItem(cooldownKey, String(Date.now() + 30_000)); } catch { /* Optional retry hint. */ }
    } finally {
      if (syncInFlight.current === session) { syncInFlight.current = null; setIsSyncing(false); }
    }
  }, [fetchData, user?.id]);

  useEffect(() => {
    if (!user?.hasGoogleLinked || user.gmailNeedsReconnect || user.gmailSyncMode !== 'activity' || user.deletionReady || user.accountDeletionPending) return;
    return subscribeToActivitySync(() => { void fetchData(); void handleSyncGmail('auto'); });
  }, [user?.id, user?.hasGoogleLinked, user?.gmailNeedsReconnect, user?.gmailSyncMode, user?.deletionReady, user?.accountDeletionPending, handleSyncGmail]);

  // Handle OAuth Token and Error from Redirect Callback URL
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    const authCode = params.get('auth_code');
    const authError = params.get('error');
    const gmailResult = params.get('gmail_result');
    if (gmailResult) {
      window.history.replaceState({}, document.title, '/profile');
      setIsProfilePage(true);
      setProfileInitialSection('connections');
      const session = applicationsCache.getSession();
      if (session) void authApi.completeGmailConnection(gmailResult).then(async result => {
        if (!applicationsCache.isSameSession(session)) return;
        setGmailConnectionResult(result);
        setGmailSyncError(null);
        await fetchData();
      }).catch((error: unknown) => {
        if (applicationsCache.isSameSession(session)) setGmailConnectionResult({ userId: session.userId, connected: false,
          message: error instanceof Error ? error.message : 'Unable to check Gmail connection. Please retry.' });
      });
    }
    if (params.get('account_action') === 'delete') setIsProfilePage(true);
    if (params.get('gmail_watch') === 'failed') {
      setGmailWatchWarning('Gmail connected, but automatic tracking could not be started. You can still sync manually.');
    }

    if (authError) {
      alert(`Authentication Error: ${decodeURIComponent(authError)}`);
      window.history.replaceState({}, document.title, window.location.pathname);
    } else if (authCode) {
      window.history.replaceState({}, document.title, window.location.pathname);
      applicationsCache.clear();
      localStorage.removeItem('applytrack_token');
      localStorage.removeItem('applytrack_user');
      setUser(null);
      setApplications([]);
      setPendingFollowUps([]);
      void authApi.exchangeCode(authCode)
        .then((exchangedToken) => {
          localStorage.setItem('applytrack_token', exchangedToken);
          return fetchData();
        })
        .catch((error: unknown) => {
          alert(error instanceof Error ? error.message : 'Unable to complete sign-in. Please start a new sign-in.');
        }).finally(() => setAuthExchanging(false));
    } else if (token) {
      // Transitional compatibility for callbacks from a previously deployed backend.
      applicationsCache.clear();
      localStorage.removeItem('applytrack_user');
      setUser(null);
      setApplications([]);
      setPendingFollowUps([]);
      localStorage.setItem('applytrack_token', token);
      window.history.replaceState({}, document.title, window.location.pathname);
      void fetchData().finally(() => setAuthExchanging(false));
    }

    // Handle Mobile Share Target (PWA) incoming parameters from query string or hash
    const hashStr = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
    const hashParams = new URLSearchParams(hashStr);

    const rawUrl = params.get('url') || hashParams.get('url') || '';
    const rawText = params.get('text') || hashParams.get('text') || '';
    const rawTitle = params.get('title') || hashParams.get('title') || '';

    if (rawUrl || rawText || rawTitle) {
      setShareInitialData(parseSharedJob({ url: rawUrl, text: rawText, title: rawTitle }));
      setIsShareChoiceOpen(true);
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, [fetchData]);

  useEffect(() => {
    if (!user || authExchanging) return;
    const pending = shareCapture.read();
    if (!pending) return;
    if (pending.kind === 'saved') { setSharedSavedJob(pending.fields); setActiveView('saved'); }
    else { setShareInitialData(pending.fields); setIsNewModalOpen(true); }
    shareCapture.clear();
  }, [user?.id, authExchanging]);

  const openNewOpportunity = () => {
    if (!user) { setIsLoginModalOpen(true); return; }
    if (activeView === 'saved') setSharedSavedJob({ companyName: '', roleTitle: '' });
    else setIsNewModalOpen(true);
  };
  const chooseSharedOpportunity = (kind: 'saved' | 'application') => {
    const fields: SharedOpportunity = { companyName: (shareInitialData?.companyName || '').slice(0, 200), roleTitle: (shareInitialData?.roleTitle || '').slice(0, 300), jobUrl: (shareInitialData?.jobUrl || '').slice(0, 2048), source: shareInitialData?.source, companyDomain: shareInitialData?.companyDomain };
    setIsShareChoiceOpen(false);
    if (!user) { shareCapture.keep(kind, fields); setIsLoginModalOpen(true); return; }
    if (kind === 'saved') { setSharedSavedJob(fields); setActiveView('saved'); }
    else setIsNewModalOpen(true);
  };

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  useEffect(() => {
    const handleAccountChange = (event: StorageEvent) => {
      const ownerId = applicationsCache.getSession()?.userId;
      if (ownerId && event.key === `applytrack_gmail_manual_sync_${ownerId}`) {
        setLastManualSyncAt(event.newValue);
        void fetchData();
        return;
      }
      if (event.key !== 'applytrack_token' && event.key !== null) return;
      applicationOwner.current = applicationsCache.getSession()?.userId ?? null;
      setApplications(applicationsCache.read()?.applications ?? []);
      setUser(getCachedSessionUser());
      setPendingFollowUps([]);
      void fetchData();
    };
    window.addEventListener('storage', handleAccountChange);
    return () => window.removeEventListener('storage', handleAccountChange);
  }, [fetchData]);

  // Handle Drag-and-Drop Column Shifts (Optimistic UI)
  const handleStatusChange = async (appId: string, newStatus: ApplicationStatus) => {
    const session = applicationsCache.getSession();
    const previous = applications.find(application => application.id === appId);
    if (!session || session.userId !== user?.id || !previous || previous.status === newStatus || pendingStageChanges.current.has(appId)) return;
    if (['OFFER', 'REJECTED', 'GHOSTED'].includes(previous.status) && !['OFFER', 'REJECTED', 'GHOSTED'].includes(newStatus)) {
      setReopenRequest({ id: appId, status: newStatus });
      setSelectedApp(previous);
      return;
    }
    pendingStageChanges.current.add(appId);
    setBoardError(null);
    setApplications((prev) =>
      prev.map((app) => (app.id === appId ? { ...app, status: newStatus } : app))
    );

    try {
      const updated = await applicationsApi.updateStatus(appId, newStatus, previous.version);
      if (applicationsCache.isSameSession(session)) {
        setApplications(prev => prev.map(application => application.id === appId && (application.version ?? -1) <= (updated.version ?? -1) ? updated : application));
        followupsRevision.current++;
        if (!recruiterFollowUpEligible(updated)) setPendingFollowUps(current => current.filter(item => item.applicationId !== appId));
        void fetchData();
      }
    } catch (error) {
      if (applicationsCache.isSameSession(session)) {
        const latest = error instanceof ApplicationConflictError ? error.currentApplication : null;
        setApplications(current => current.map(application => {
          if (application.id !== appId) return application;
          if (latest) return (application.version ?? -1) > (latest.version ?? -1) ? application : latest;
          return application.version === previous.version ? { ...application, status: previous.status } : application;
        }));
        setBoardError(error instanceof ApplicationConflictError ? error.message : `Couldn't confirm the stage change for ${previous.companyName}. Please try again.`);
        void fetchData();
      }
    } finally {
      pendingStageChanges.current.delete(appId);
    }
  };

  const handleAssessmentSubmission = async (application: Application, interviewProgress?: InterviewProgress) => {
    const session = applicationsCache.getSession();
    const id = application.id;
    if (!session || session.userId !== user?.id || pendingStageChanges.current.has(id)) return;
    pendingStageChanges.current.add(id);
    setAssessmentError(null);
    try {
      const assessmentSubmission = 'submit';
      const updated = await applicationsApi.update(id, { expectedVersion: application.version, ...(interviewProgress ? { interviewProgress } : { assessmentSubmission }) });
      if (!applicationsCache.isSameSession(session)) return;
      setApplications(current => current.map(item => item.id === id && (item.version ?? -1) <= (updated.version ?? -1) ? updated : item));
      setSelectedApp(current => current?.id === id && (current.version ?? -1) <= (updated.version ?? -1) ? updated : current);
      if (updated.assessmentSubmittedAt || updated.interviewCompletedAt) setPendingFollowUps(current => current.filter(item => item.applicationId !== id));
      followupsRevision.current++;
      void fetchData();
    } catch (error) {
      if (applicationsCache.isSameSession(session)) {
        setAssessmentError(error instanceof Error ? error.message : 'Unable to update the application.');
        if (error instanceof ApplicationConflictError) {
          const latest = error.currentApplication;
          if (latest) {
            setApplications(current => current.map(item => item.id === id ? latest : item));
            setSelectedApp(current => current?.id === id ? latest : current);
          }
          void fetchData();
        }
      }
    } finally {
      pendingStageChanges.current.delete(id);
    }
  };

  const handleOpenDraft = (appId: string, company: string, role: string) => {
    const reminder = pendingFollowUps.find(item => item.applicationId === appId);
    setDraftModalData({
      isOpen: true,
      appId,
      company,
      role,
      followUpCount: reminder?.followUpCount ?? applications.find(item => item.id === appId)?.followUpCount ?? 0,
      threadId: reminder?.gmailThreadId || ''
    });
  };

  const handleArchiveApplication = async (appId: string) => {
    const target = applications.find((a) => a.id === appId);
    const company = target?.companyName || 'this application';
    if (!window.confirm(`Archive "${company}"?`)) {
      return;
    }

    // Optimistic UI removal
    setApplications((prev) => prev.filter((a) => a.id !== appId));
    setPendingFollowUps((prev) => prev.filter((p) => p.applicationId !== appId));

    try {
      await applicationsApi.archive(appId);
    } catch {
      // Rollback on failure
      void fetchData();
    }
  };

  const handleBatchArchive = async (ids: string[]) => {
    if (!ids || ids.length === 0) return;
    if (isListArchiving) throw new Error('An archive is already in progress.');
    const session = applicationsCache.getSession();
    if (!session || session.userId !== user?.id || !ids.every(id => applications.some(application => application.id === id))) throw new Error('These applications are unavailable. Refresh and try again.');
    setIsListArchiving(true);
    try {
      if (ids.length === 1) await applicationsApi.archive(ids[0]);
      else await applicationsApi.batchArchive(ids);
      if (!applicationsCache.isSameSession(session)) return;
      setApplications(previous => previous.filter(application => !ids.includes(application.id)));
      setPendingFollowUps(previous => previous.filter(followUp => !ids.includes(followUp.applicationId)));
    } finally { if (applicationsCache.isSameSession(session)) setIsListArchiving(false); }
  };

  const handleDismissFollowUp = async (appId: string, expectedVersion?: number) => {
    const session = applicationsCache.getSession();
    if (!session || snoozingFollowUps.current.has(appId)) throw new Error('This reminder is already being updated.');
    snoozingFollowUps.current.add(appId);
    try {
      const { nextFollowUpDate, version } = await followupsApi.dismiss(appId, 7, expectedVersion);
      if (!applicationsCache.isSameSession(session)) throw new Error('Your session changed. Refresh to check this reminder.');
      followupsRevision.current++;
      const cached = applicationsCache.read()?.applications.find(application => application.id === appId);
      if (cached && (cached.version ?? -1) <= version) applicationsCache.upsert(session, { ...cached, nextFollowUpDate, version });
      else applicationsCache.markChanged(session);
      setApplications(previous => previous.map(application => application.id === appId && (application.version ?? -1) <= version ? { ...application, nextFollowUpDate, version } : application));
      setPendingFollowUps(previous => previous.filter(item => item.applicationId !== appId));
    } catch (error) {
      if (applicationsCache.isSameSession(session)) void fetchData();
      throw error;
    } finally { snoozingFollowUps.current.delete(appId); }
  };

  // Filter applications by search query and sidebar priority filter
  const filteredApplications = useMemo(() => {
    return applications.filter((app) => {
      if (selectedPriority && app.priority !== selectedPriority) {
        return false;
      }
      if (!searchQuery.trim()) return true;
      const query = searchQuery.trim().toLowerCase();
      return (
        app.companyName.toLowerCase().includes(query) ||
        app.roleTitle.toLowerCase().includes(query) ||
        (app.location && app.location.toLowerCase().includes(query))
      );
    });
  }, [applications, searchQuery, selectedPriority]);
  const listApplications = useMemo(() => filterApplicationList(applications, { search: searchQuery, priority: selectedPriority, status: listStatus, sort: listSort, repliedOnly: listCohort?.repliedOnly, appliedFrom: listCohort?.from, appliedThrough: listCohort?.through }), [applications, searchQuery, selectedPriority, listStatus, listSort, listCohort]);
  const clearListFilters = () => { setSearchQuery(''); setSelectedPriority(null); setListStatus('ALL'); setListCohort(null); };
  const openInsightsList = (metric: InsightsMetric, cohort: InsightsCohort) => {
    setSearchQuery(''); setSelectedPriority(null); setListStatus(metric === 'REPLIED' ? 'ALL' : metric); setListSort('newest');
    setListCohort({ ...cohort, repliedOnly: metric === 'REPLIED' }); setActiveView('list');
  };
  const openInsightsBoard = () => { setSearchQuery(''); setSelectedPriority(null); setMobileBoardStage('ALL'); setActiveView('board'); };

  const profileSettings = (
    <ProfilePopover
      key={`profile-${user?.id || 'signed-out'}`}
      isOpen={isProfilePage || isProfileOpen || Boolean(user?.accountDeletionPending)}
      presentation={isProfilePage || user?.accountDeletionPending ? 'page' : 'modal'}
      onClose={isProfilePage ? closeProfilePage : () => setIsProfileOpen(false)}
      user={user}
      onLogout={() => {
        void authApi.logout();
        setUser(null);
        setApplications([]);
        setPendingFollowUps([]);
        setIsProfileOpen(false);
        if (isProfilePage) closeProfilePage();
      }}
      onProfileUpdated={updated => setUser(previous => previous?.id === updated.id && applicationsCache.getSession()?.userId === updated.id ? { ...previous, ...updated } : previous)}
      onDirtyChange={dirty => { profileHasUnsaved.current = dirty; }}
      onAccountDeleted={result => {
        setUser(null); setApplications([]); setPendingFollowUps([]);
        setIsProfileOpen(false); setIsProfilePage(false);
        window.history.replaceState({}, '', '/');
        setAccountDeletedMessage(result.providerCleanupIncomplete
          ? 'Your ApplyTrack account was deleted. Some provider permissions could not be revoked; remove ApplyTrack in your provider’s connected-app settings.'
          : 'Your ApplyTrack account and stored data have been permanently deleted.');
      }}
      applications={applications}
      initialSection={profileInitialSection}
      gmailConnectionResult={gmailConnectionResult?.userId === user?.id ? gmailConnectionResult : null}
      gmailSync={{
        isSyncing,
        lastManualSyncAt,
        error: gmailSyncError || gmailWatchWarning,
        onConnect: () => { void connectGmail(); },
        isConnecting: connectingGmailOwner === user?.id,
        onSync: () => { void handleSyncGmail('manual'); }
      }}
    />
  );

  const syncFeedback = <>
    {user && gmailSyncFeedback ? (
    <GmailSyncFeedback key={`${user.id}:${gmailSyncFeedback.kind}:${gmailSyncFeedback.message}`}
      feedback={gmailSyncFeedback} onDismiss={dismissSyncFeedback} onSettings={openProfile}
      onReview={() => setGmailReviewOwner(user.id)} />
    ) : null}
    {user && gmailReviewOwner === user.id && !user.accountDeletionPending && <GmailReviewPanel key={user.id} applications={applicationOwner.current === user.id ? applications : []}
      onClose={() => setGmailReviewOwner(null)} onResolved={() => { setGmailSyncFeedback(null); void fetchData(); window.dispatchEvent(new Event('applytrack-applications-changed')); }} />}
  </>;
  const showWorkspaceLoading = authExchanging || (workspaceLoading && Boolean(localStorage.getItem('applytrack_token')));

  if (isProfilePage || user?.accountDeletionPending) {
    return (
      <>
        {profileSettings}
        {syncFeedback}
        {!user && (showWorkspaceLoading ? <WorkspaceLoading view="profile" /> : workspaceError ? <WorkspaceLoadError onRetry={() => { void fetchData(); }} /> : (
          <main className="profile-page-empty">
            <button type="button" className="profile-page-back" onClick={closeProfilePage}>Back</button>
            <h1>Profile & Settings</h1>
            <p>Sign in to manage your profile and job search settings.</p>
            <button type="button" className="profile-page-login" onClick={() => setIsLoginModalOpen(true)}>Sign in</button>
          </main>
        ))}
        <LoginModal isOpen={isLoginModalOpen} onClose={() => setIsLoginModalOpen(false)} />
      </>
    );
  }

  if (shouldShowLanding({ pathname: window.location.pathname, search: window.location.search, hash: window.location.hash,
    hasUser: Boolean(user), hasSession: Boolean(localStorage.getItem('applytrack_token')), authExchanging,
    isSharing: Boolean(isShareChoiceOpen || shareInitialData || sharedSavedJob) })) {
    return <>
      <LandingPage onStartTracking={() => setIsLoginModalOpen(true)} />
      <LoginModal isOpen={isLoginModalOpen} onClose={() => setIsLoginModalOpen(false)} />
    </>;
  }

  return (
    <div style={{ display: 'flex', minHeight: '100vh', backgroundColor: 'var(--bg-app)' }}>
      {/* 1. Left Sidebar Navigation (Image 1 Style) */}
      <Sidebar
        activeView={activeView}
        setActiveView={setActiveView}
        pendingFollowUpsCount={pendingFollowUps.length}
        totalApplicationsCount={applications.length}
        user={user}
        onOpenLogin={() => setIsLoginModalOpen(true)}
        onLogout={() => {
          void authApi.logout();
          setUser(null);
          setApplications([]);
          setPendingFollowUps([]);
        }}
        onOpenProfile={openProfile}
        onOpenHelp={() => setTourOpenRequest(previous => previous + 1)}
      />

      {/* 2. Main Workspace Layout */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, overflowX: 'hidden' }}>
        {/* Top Header Navbar */}
        <Navbar
          activeView={activeView}
          setActiveView={setActiveView}
          pendingFollowUpsCount={pendingFollowUps.length}
          totalApplicationsCount={applications.length}
          onOpenNewModal={openNewOpportunity}
          user={user}
          onOpenLogin={() => setIsLoginModalOpen(true)}
          onLogout={() => {
            void authApi.logout();
            setUser(null);
            setApplications([]);
            setPendingFollowUps([]);
          }}
          onSyncGmail={() => { void handleSyncGmail('manual'); }}
          onConnectGmail={openConnections}
          onReview={() => { if (user) setGmailReviewOwner(user.id); }}
          isSyncing={isSyncing}
          onOpenProfile={openProfile}
          onOpenHelp={() => setTourOpenRequest(previous => previous + 1)}
        />

        {/* View Content */}
        <main className="has-mobile-bottom-nav" style={{ flex: 1 }}>
          {accountDeletedMessage && <div role="status" className="workspace-sync-notice">{accountDeletedMessage}</div>}
          {syncFeedback}
          {activeView === 'saved' && <SavedJobsPage key={user?.id || 'signed-out'} user={user} onSignIn={() => setIsLoginModalOpen(true)}
            sharedJob={sharedSavedJob} onShareConsumed={() => setSharedSavedJob(null)} onApplied={() => { void fetchData(); }}
            onOpenApplication={async id => {
              const session = applicationsCache.getSession();
              const application = await applicationsApi.getById(id);
              if (session && applicationsCache.isSameSession(session)) {
                if (!application) throw new Error('This application is unavailable or archived.');
                setSelectedApp(application);
              }
            }} />}
          {/* VIEW 1: KANBAN BOARD */}
          {activeView === 'board' && (
            <div>
              <PipelineToolbar count={filteredApplications.length} total={applications.length}
                loading={showWorkspaceLoading && applications.length === 0}
                search={searchQuery} onSearch={setSearchQuery} priority={selectedPriority} onPriority={setSelectedPriority}
                sort={pipelineSort} onSort={setPipelineSort}
                onAdd={() => user ? setIsNewModalOpen(true) : setIsLoginModalOpen(true)} />

              {/* Kanban Multi-Column Board */}
              {boardError && <div className="pipeline-feedback" role="alert"><span>{boardError}</span><button type="button" onClick={() => setBoardError(null)} aria-label="Dismiss stage update error">Dismiss</button></div>}
              {assessmentError && <div className="pipeline-feedback" role="alert"><span>{assessmentError}</span><button type="button" onClick={() => setAssessmentError(null)}>Dismiss</button></div>}
              {showWorkspaceLoading && applications.length === 0 ? <WorkspaceLoading /> : workspaceError && applications.length === 0 ? <WorkspaceLoadError onRetry={() => { void fetchData(); }} /> : <KanbanBoard
                applications={filteredApplications}
                onCardClick={(app) => setSelectedApp(app)}
                onStatusChange={handleStatusChange}
                onAssessmentSubmission={handleAssessmentSubmission}
                onArchive={handleArchiveApplication}
                sortBy={pipelineSort}
                mobileStage={mobileBoardStage}
                onMobileStageChange={setMobileBoardStage}
                hasFilters={Boolean(searchQuery.trim() || selectedPriority)}
                onClearFilters={() => { setSearchQuery(''); setSelectedPriority(null); }}
                onAddApplication={() => user ? setIsNewModalOpen(true) : setIsLoginModalOpen(true)}
              />}
            </div>
          )}

          {/* VIEW 2: APPLICATIONS LIST VIEW */}
          {activeView === 'list' && (
            <div>
              <ApplicationsListToolbar count={listApplications.length} total={applications.length} loading={showWorkspaceLoading && applications.length === 0} busy={isListArchiving}
                search={searchQuery} onSearch={setSearchQuery} priority={selectedPriority} onPriority={setSelectedPriority}
                status={listStatus} onStatus={setListStatus} sort={listSort} onSort={setListSort} onClear={clearListFilters}
                contextLabel={listCohort ? 'Insights: ' + listCohort.label + (listCohort.repliedOnly ? ' · Replied only' : '') : undefined}
                onAdd={() => user ? setIsNewModalOpen(true) : setIsLoginModalOpen(true)} />

              {showWorkspaceLoading && applications.length === 0 ? <WorkspaceLoading view="list" /> : workspaceError && applications.length === 0 ? <WorkspaceLoadError onRetry={() => { void fetchData(); }} /> : <ApplicationsListView
                key={user?.id || 'signed-out'}
                applications={listApplications}
                archiving={isListArchiving}
                selectionScope={JSON.stringify([searchQuery, selectedPriority, listStatus, listCohort])}
                onSelectApplication={(app) => setSelectedApp(app)}
                onArchive={id => handleBatchArchive([id])}
                onBatchArchive={handleBatchArchive}
                hasFilters={Boolean(searchQuery.trim() || selectedPriority || listStatus !== 'ALL' || listCohort)}
                onClearFilters={clearListFilters}
                onAddApplication={() => user ? setIsNewModalOpen(true) : setIsLoginModalOpen(true)}
              />}
            </div>
          )}

          {/* VIEW 3: CAL AI STATS & INSIGHTS (DESKTOP ADAPTATION) */}
          {activeView === 'analytics' && (
            <AnalyticsView
              applications={applications}
              range={insightsRange} onRangeChange={setInsightsRange}
              loading={authExchanging || workspaceLoading || insightsRefreshing} error={workspaceError} readState={insightsRead}
              gmailConnected={user?.hasGoogleLinked} gmailLastSyncedAt={user?.gmailLastSyncAt}
              onRefresh={() => { void fetchData(); }} onOpenList={openInsightsList}
              onNavigateToBoard={openInsightsBoard}
              onAddApplication={() => user ? setIsNewModalOpen(true) : setIsLoginModalOpen(true)}
            />
          )}

          {/* VIEW 4: FOLLOW-UP RADAR */}
          {activeView === 'radar' && (
            <FollowUpRadarView
              key={user?.id || 'signed-out'}
              pendingFollowUps={pendingFollowUps}
              applications={applications}
              onOpenInterview={setSelectedApp}
              loading={authExchanging || followupsLoading}
              error={followupsError}
              search={followupsSearch} onSearch={setFollowupsSearch}
              onRefresh={() => { void fetchData(); }}
              onOpenDraft={handleOpenDraft}
              onDismiss={handleDismissFollowUp}
              onNavigateToBoard={() => setActiveView('board')}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <MobileBottomNav
        activeView={activeView}
        setActiveView={setActiveView}
        pendingFollowUpsCount={pendingFollowUps.length}
        onOpenNewModal={openNewOpportunity}
      />

      {/* Modals & Dialogs */}
      <DraftModal
        applicationVersion={applications.find(application => application.id === draftModalData.appId)?.version}
        isOpen={draftModalData.isOpen}
        applicationId={draftModalData.appId}
        companyName={draftModalData.company}
        roleTitle={draftModalData.role}
        followUpCount={draftModalData.followUpCount}
        threadId={draftModalData.threadId}
        onClose={() => setDraftModalData((prev) => ({ ...prev, isOpen: false }))}
        onMarkSentSuccess={() => {
          applicationsCache.markChanged(applicationsCache.getSession());
          void fetchData();
        }}
      />

      <ApplicationModal
        initialStatus={reopenRequest?.id === selectedApp?.id ? reopenRequest?.status : undefined}
        application={selectedApp}
        isOpen={Boolean(selectedApp)}
        onClose={() => { setSelectedApp(null); setReopenRequest(null); setAssessmentError(null); }}
        onAssessmentSubmission={handleAssessmentSubmission}
        onInterviewProgress={handleAssessmentSubmission}
        assessmentError={assessmentError}
        onUpdateSuccess={() => {
          followupsRevision.current++;
          void fetchData();
        }}
      />

      <AddApplicationModal
        isOpen={isNewModalOpen && Boolean(user)}
        initialData={shareInitialData}
        onClose={() => {
          setIsNewModalOpen(false);
          setShareInitialData(null);
        }}
        onSuccess={() => {
          setShareInitialData(null);
          void fetchData();
        }}
      />

      <LoginModal
        isOpen={isLoginModalOpen}
        onClose={() => setIsLoginModalOpen(false)}
      />

      {isShareChoiceOpen && <ShareOpportunityChoice title={shareInitialData?.roleTitle} onChoose={chooseSharedOpportunity} onClose={() => setIsShareChoiceOpen(false)} />}

      {profileSettings}
      {user && <OnboardingGuide key={`onboarding-${user.id}`} user={user}
        afterLogin={introduceAfterLogin.current} openRequest={tourOpenRequest}
        ready={!showWorkspaceLoading && !workspaceError && !isProfileOpen && !isProfilePage && !isShareChoiceOpen && !sharedSavedJob && !shareInitialData && !isNewModalOpen && !selectedApp && !draftModalData.isOpen && gmailReviewOwner !== user.id && !user.deletionReady && !user.accountDeletionPending}
        onAutomaticHandled={() => { introduceAfterLogin.current = false; }}
        onCompleted={completeIntroduction} onNavigate={navigateFromTour} />}
    </div>
  );
}

export default function App() {
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '');

  const renderContent = () => {
    if (path === '/privacy' || path === '/privacy-policy') {
      return <PrivacyPolicyPage />;
    }
    if (path === '/terms' || path === '/terms-of-service') {
      return <TermsOfServicePage />;
    }
    return <AppContent />;
  };

  return (
    <ThemeProvider>
      {renderContent()}
    </ThemeProvider>
  );
}
