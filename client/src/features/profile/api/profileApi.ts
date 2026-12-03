/**
 * Profile API Client
 * Manages user profile updates and PDF resume parsing for AI Context
 */
import { User } from '../../auth/types/auth.types.js';
import { API_ENDPOINTS } from '../../../config/api.config.js';
import { aiSettings } from '../../ai/aiSettings.js';
import { applicationsCache } from '../../applications/cache/applicationsCache.js';

const API_BASE = API_ENDPOINTS.PROFILE;

function getAuthHeaders(): HeadersInit {
  const token = localStorage.getItem('applytrack_token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

export interface ProfilePreferences {
  targetRole?: string;
  topSkills?: string[];
  portfolioLink?: string;
  topProjects?: string[];
  followUpCadenceDays?: number;
  notificationsEnabled?: boolean;
  onboardingCompleted?: boolean;
}

export interface UpdateProfilePayload {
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

async function requestProfile(path: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<unknown> {
  const session = applicationsCache.getSession();
  if (!session) throw new Error('Sign in before updating your profile.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` }, cache: 'no-store', signal: controller.signal });
    const result = await response.json().catch(() => null) as { data?: unknown; message?: string; error?: string } | null;
    if (!applicationsCache.isSameSession(session)) throw new Error('Account changed. The previous response was ignored.');
    if (!response.ok) throw new Error(result?.message || result?.error || 'Unable to complete the profile request. Try again.');
    if (!result || result.data === undefined) throw new Error('Invalid profile response. Refresh and try again.');
    return result.data;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('The profile request timed out. Please try again shortly.');
    throw error;
  } finally { clearTimeout(timeout); }
}
function profileResult(data: unknown): User {
  if (!data || typeof data !== 'object') throw new Error('Invalid profile response.');
  const value = data as User;
  if (typeof value.id !== 'string' || typeof value.email !== 'string' || value.id !== applicationsCache.getSession()?.userId) throw new Error('Profile response belongs to another account.');
  return value;
}

export const profileApi = {
  async getProfile(): Promise<User | null> {
    return profileResult(await requestProfile(API_BASE));
  },
  async getProviderPhoto(): Promise<string> {
    const data = await requestProfile(`${API_BASE}/provider-photo`) as { avatarUrl?: unknown };
    if (typeof data.avatarUrl !== 'string' || !data.avatarUrl.startsWith('https://')) throw new Error('The provider did not return a photo.');
    return data.avatarUrl;
  },

  async parseResume(fileBase64: string, fileName?: string): Promise<{ fullName?: string; preferences: ProfilePreferences }> {
    const ai = aiSettings.get();
    const data = await requestProfile(`${API_BASE}/resume`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ fileBase64, fileName, ai })
    }, 45_000).finally(() => { if (ai.mode === 'free') aiSettings.notifyUsageUpdated(); });
    if (!data || typeof data !== 'object' || !('preferences' in data)) throw new Error('Invalid resume preview.');
    return data as { fullName?: string; preferences: ProfilePreferences };
  },

  async updateProfile(payload: UpdateProfilePayload): Promise<User> {
    const data = await requestProfile(`${API_BASE}`, {
      method: 'PUT',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload)
    });
    return profileResult(data);
  }
};

export default profileApi;
