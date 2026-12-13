/**
 * Auth API Client
 */
import { User, GmailConnectionResult } from '../types/auth.types.js';
import { API_ENDPOINTS } from '../../../config/api.config.js';
import { applicationsCache } from '../../applications/cache/applicationsCache.js';
import { aiSettings } from '../../ai/aiSettings.js';
import { purgeDeletedAccountData } from '../../profile/api/accountDeletionApi.js';
import { savedJobsCache } from '../../saved-jobs/savedJobsCache.js';

let pendingProfile: { token: string; generation: number | undefined; request: Promise<User | null> } | null = null;

export function getCachedSessionUser(): User | null {
  const session = applicationsCache.getSession();
  if (!session) return null;
  try {
    const raw = localStorage.getItem('applytrack_user');
    const cached = raw ? JSON.parse(raw) as Partial<User> | null : null;
    return cached?.id === session.userId && typeof cached.email === 'string' ? cached as User : null;
  } catch {
    return null;
  }
}

function getAuthHeaders(): HeadersInit {
  const token = localStorage.getItem('applytrack_token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

export const authApi = {
  getGoogleAuthUrl(): string {
    return API_ENDPOINTS.AUTH.GOOGLE;
  },

  getGitHubAuthUrl(): string {
    return API_ENDPOINTS.AUTH.GITHUB;
  },

  async startGmailConnection(): Promise<string> {
    const session = applicationsCache.getSession();
    if (!session) throw new Error('Sign in before connecting Gmail.');
    const res = await fetch(API_ENDPOINTS.AUTH.GMAIL_CONNECT, { method: 'POST', headers: getAuthHeaders(), body: '{}' });
    const json = await res.json() as { data?: { url?: string }; message?: string; error?: string };
    if (!applicationsCache.isSameSession(session)) throw new Error('Your account changed. Open Connections and try again.');
    if (!res.ok || !json.data?.url) throw new Error(json.message || json.error || 'Unable to start Gmail connection.');
    const url = new URL(json.data.url);
    if (url.origin !== 'https://accounts.google.com') throw new Error('Invalid Gmail authorization destination.');
    return url.href;
  },

  async completeGmailConnection(code: string): Promise<GmailConnectionResult> {
    const session = applicationsCache.getSession();
    if (!session) throw new Error('Sign in to check your Gmail connection.');
    const res = await fetch(API_ENDPOINTS.AUTH.GMAIL_RESULT, {
      method: 'POST', headers: getAuthHeaders(), body: JSON.stringify({ code })
    });
    const json = await res.json() as { data?: GmailConnectionResult; message?: string; error?: string };
    if (!applicationsCache.isSameSession(session)) throw new Error('Your account changed. Open Connections and try again.');
    if (!res.ok || json.data?.userId !== session.userId || typeof json.data.connected !== 'boolean' || typeof json.data.message !== 'string') {
      throw new Error(json.message || json.error || 'Gmail connection result expired or belongs to another account. Please retry.');
    }
    return json.data;
  },

  async exchangeCode(code: string): Promise<string> {
    let res: Response;
    try {
      res = await fetch(API_ENDPOINTS.AUTH.EXCHANGE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code })
      });
    } catch {
      throw new Error('Unable to reach the sign-in server. Check your connection and start a new sign-in.');
    }
    const json = await res.json().catch(() => null) as { data?: { token?: unknown }; code?: string } | null;
    if (res.status === 401) throw new Error('This sign-in code expired or was already used. Please start a new sign-in.');
    if (res.status === 429) throw new Error('Too many sign-in attempts. Wait a few minutes, then start a new sign-in.');
    if (res.status >= 500) throw new Error(json?.code === 'AUTH_DATABASE_UNAVAILABLE'
      ? 'Sign-in could not reach the application database. Please try signing in again shortly.'
      : 'The sign-in service is temporarily unavailable. Please try signing in again shortly.');
    if (!res.ok || typeof json?.data?.token !== 'string' || !json.data.token) {
      throw new Error('The sign-in server returned an invalid response. Please start a new sign-in.');
    }
    return json.data.token;
  },

  getMe(): Promise<User | null> {
    const token = localStorage.getItem('applytrack_token');
    const session = applicationsCache.getSession();
    if (!token) {
      savedJobsCache.clearAll();
      localStorage.removeItem('applytrack_user');
      applicationsCache.clear();
      return Promise.resolve(null);
    }

    if (pendingProfile?.token === token && pendingProfile.generation === session?.generation) {
      return pendingProfile.request;
    }

    const request = (async (): Promise<User | null> => {
      try {
        const res = await fetch(API_ENDPOINTS.AUTH.ME, {
          headers: getAuthHeaders(),
          cache: 'no-store'
        });
        if (localStorage.getItem('applytrack_token') !== token
          || (session && !applicationsCache.isSameSession(session))) return null;

        if (res.status === 401) {
          const failure = await res.json().catch(() => ({})) as { code?: string };
          if (localStorage.getItem('applytrack_token') !== token
            || (session && !applicationsCache.isSameSession(session))) return null;
          if (failure.code === 'ACCOUNT_DELETED' && session) purgeDeletedAccountData(session.userId);
          savedJobsCache.clearAll();
          // Token is genuinely expired or invalidated by server
          localStorage.removeItem('applytrack_token');
          localStorage.removeItem('applytrack_user');
          applicationsCache.clear();
          return null;
        }

        if (!res.ok) {
          // Server cold-start (502/503/504) or temporary failure - keep session intact
          return getCachedSessionUser();
        }

        const json = await res.json() as { data?: User };
        if (localStorage.getItem('applytrack_token') !== token
          || (session && !applicationsCache.isSameSession(session))) return null;
        if (json.data && json.data.id === session?.userId) {
          try {
            localStorage.setItem('applytrack_user', JSON.stringify(json.data));
          } catch {
            // A full browser cache must not discard a successful profile response.
          }
          return json.data;
        }
        return null;
      } catch {
        // Network drop or Render waking up - preserve cached user so user is not kicked out
        return localStorage.getItem('applytrack_token') === token
          && (!session || applicationsCache.isSameSession(session)) ? getCachedSessionUser() : null;
      }
    })().finally(() => {
      if (pendingProfile?.request === request) pendingProfile = null;
    });
    pendingProfile = { token, generation: session?.generation, request };
    return request;
  },

  async logout(): Promise<void> {
    const headers = getAuthHeaders();
    pendingProfile = null;
    savedJobsCache.clearAll();
    aiSettings.lock();
    // Clear locally before awaiting the server, so in-flight responses cannot
    // restore a signed-out account's profile or application cache.
    localStorage.removeItem('applytrack_token');
    localStorage.removeItem('applytrack_user');
    applicationsCache.clear();
    const closeDevicePush = async () => {
      if (typeof navigator === 'undefined' || !navigator.serviceWorker) return;
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (!subscription || applicationsCache.getSession()) return;
      await subscription.unsubscribe();
      await fetch(`${API_ENDPOINTS.NOTIFICATIONS}/unsubscribe`, { method: 'DELETE', headers, body: JSON.stringify({ endpoint: subscription.endpoint }) });
    };
    await Promise.allSettled([fetch(API_ENDPOINTS.AUTH.LOGOUT, { method: 'POST', headers, body: JSON.stringify({}) }), closeDevicePush()]);
  }
};

export default authApi;
