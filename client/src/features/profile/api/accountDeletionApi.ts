import { API_ENDPOINTS } from '../../../config/api.config.js';
import { applicationsCache } from '../../applications/cache/applicationsCache.js';
import { aiSettings } from '../../ai/aiSettings.js';
import { savedJobsCache } from '../../saved-jobs/savedJobsCache.js';

export interface AccountDeletionResult { deleted: boolean; providerCleanupIncomplete: boolean }
export function purgeDeletedAccountData(userId: string): void {
  if (applicationsCache.getSession()?.userId !== userId) return;
  savedJobsCache.clearAll();
  try { aiSettings.forget(); } catch { aiSettings.lock(); }
  for (const key of [`applytrack_ai_vault:v1:${encodeURIComponent(userId)}`, `applytrack_ai_mode:v1:${encodeURIComponent(userId)}`,
    `applytrack_gmail_manual_sync_${userId}`, `applytrack_gmail_auto_after_${userId}`, `applytrack_onboarding_completed_${encodeURIComponent(userId)}`]) {
    try { localStorage.removeItem(key); } catch { /* Session invalidation below still fences old responses. */ }
  }
  applicationsCache.clear();
  try { localStorage.removeItem('applytrack_token'); localStorage.removeItem('applytrack_user'); } catch { /* Storage unavailable. */ }
}
const headers = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('applytrack_token') || ''}` });
export const accountDeletionApi = {
  async reauthenticate(provider: 'google' | 'github'): Promise<string> {
    const response = await fetch(`${API_ENDPOINTS.AUTH.ME.replace(/\/me$/, '')}/reauth-delete`, {
      method: 'POST', headers: headers(), body: JSON.stringify({ provider })
    });
    const result = await response.json() as { data?: { url: string }; error?: string; message?: string };
    if (!response.ok || !result.data?.url) throw new Error(result.message || result.error || 'Unable to start verification.');
    return result.data.url;
  },
  async deleteAccount(userId: string, email: string, confirmation: string): Promise<AccountDeletionResult> {
    const session = applicationsCache.getSession();
    if (session?.userId !== userId) throw new Error('Account changed. Please verify again.');
    const response = await fetch(`${API_ENDPOINTS.PROFILE}/account`, { method: 'DELETE', headers: headers(),
      body: JSON.stringify({ userId, email, confirmation }) });
    const result = await response.json() as { data?: AccountDeletionResult; error?: string; message?: string };
    if (!response.ok || !result.data?.deleted) throw new Error(result.message || result.error || 'Account deletion did not finish.');
    if (!applicationsCache.isSameSession(session)) throw new Error('The previous account was deleted. Your current session was left unchanged.');
    if (applicationsCache.isSameSession(session)) {
      purgeDeletedAccountData(userId);
      try {
        const registration = await navigator.serviceWorker?.getRegistration();
        await (await registration?.pushManager.getSubscription())?.unsubscribe();
      } catch { /* Provider subscriptions in our database have already been removed. */ }
    }
    return result.data;
  }
};
