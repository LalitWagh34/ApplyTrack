/**
 * Follow-Ups API Client
 */
import { PendingFollowUp, FollowUpDraft } from '../types/followup.types.js';
import { API_BASE_URL, API_ENDPOINTS } from '../../../config/api.config.js';
import { aiSettings } from '../../ai/aiSettings.js';

const API_BASE = API_ENDPOINTS.FOLLOWUPS;
const pendingDrafts = new Map<string, Promise<FollowUpDraft>>();
export interface DraftAiUsage { used: number; limit: number }

function isPendingFollowUp(value: unknown): value is PendingFollowUp {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.applicationId === 'string' && row.applicationId.length > 0
    && typeof row.companyName === 'string' && typeof row.roleTitle === 'string'
    && typeof row.appliedDate === 'string' && typeof row.followUpCount === 'number'
    && Number.isInteger(row.followUpCount) && row.followUpCount >= 0
    && (row.nextFollowUpDate === undefined || row.nextFollowUpDate === null || typeof row.nextFollowUpDate === 'string');
}

function getAuthHeaders(): HeadersInit {
  const token = localStorage.getItem('applytrack_token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

export const followupsApi = {
  async getAiUsage(): Promise<DraftAiUsage> {
    const res = await fetch(`${API_BASE_URL}/ai/usage`, { headers: getAuthHeaders(), cache: 'no-store' });
    if (!res.ok) throw new Error('Allowance unavailable. The server will check it when you generate.');
    const json = await res.json() as { data?: { used?: unknown; limit?: unknown } };
    const used = json.data?.used, limit = json.data?.limit;
    if (typeof used !== 'number' || !Number.isSafeInteger(used) || used < 0 || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0) throw new Error('Allowance unavailable.');
    return { used, limit };
  },
  async getPending(): Promise<PendingFollowUp[]> {
    const res = await fetch(`${API_BASE}/pending`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) throw new Error('Unable to load follow-ups. Please try again.');
    const json = await res.json() as { data?: unknown };
    if (!Array.isArray(json.data) || !json.data.every(isPendingFollowUp)) throw new Error('Invalid follow-ups response. Please try again.');
    return json.data;
  },

  generateDraft(
    id: string,
    tone: 'polite_nudge' | 'value_add' | 'polite_breakup' = 'polite_nudge'
  ): Promise<FollowUpDraft> {
    const ai = aiSettings.get();
    const key = JSON.stringify([localStorage.getItem('applytrack_token'), id, tone, ai]);
    const pending = pendingDrafts.get(key);
    if (pending) return pending;
    const request = (async (): Promise<FollowUpDraft> => {
    const res = await fetch(`${API_BASE}/${id}/draft`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ tone, ai })
    }).finally(() => { if (ai.mode === 'free') aiSettings.notifyUsageUpdated(); });
    if (!res.ok) {
      const error = await res.json() as { message?: string; error?: string };
      throw new Error(error.message || error.error || 'Unable to generate a draft with the selected provider.');
    }
    const json = await res.json() as { data?: FollowUpDraft };
    if (!json?.data || typeof json.data.subject !== 'string' || typeof json.data.body !== 'string' || !json.data.subject.trim() || !json.data.body.trim() || typeof json.data.threadId !== 'string' || typeof json.data.isAiGenerated !== 'boolean') {
      throw new Error('The provider returned an invalid draft. Your current text has been kept.');
    }
    return json.data as FollowUpDraft;
    })().finally(() => { pendingDrafts.delete(key); });
    pendingDrafts.set(key, request);
    return request;
  },

  async dismiss(id: string, snoozeDays = 7): Promise<string> {
    const res = await fetch(`${API_BASE}/${id}/dismiss`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ snoozeDays })
    });
    if (!res.ok) throw new Error('Unable to snooze this follow-up. Please try again.');
    const json = await res.json() as { data?: { nextFollowUpDate?: string } };
    const date = json.data?.nextFollowUpDate;
    if (!date || !Number.isFinite(Date.parse(date))) throw new Error('Could not confirm the new reminder date. Refresh and try again.');
    return date;
  },

  async markSent(id: string, draftBody: string, requestId: string, expectedFollowUpCount: number): Promise<void> {
    const res = await fetch(`${API_BASE}/${id}/sent`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ draftBody, requestId, expectedFollowUpCount })
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({})) as { error?: string; message?: string };
      throw new Error(json.message || json.error || 'Unable to log this follow-up. Please try again.');
    }
  }
};

export default followupsApi;
