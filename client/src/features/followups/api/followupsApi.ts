/**
 * Follow-Ups API Client
 */
import { PendingFollowUp, FollowUpDraft } from '../types/followup.types.js';
import { API_BASE_URL, API_ENDPOINTS } from '../../../config/api.config.js';
import { aiSettings } from '../../ai/aiSettings.js';
import { requestAiJson } from '../../ai/aiRequest.js';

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
    && (row.version === undefined || typeof row.version === 'number' && Number.isSafeInteger(row.version) && row.version >= 0)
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
    const json = await requestAiJson(`${API_BASE_URL}/ai/usage`, { headers: getAuthHeaders(), cache: 'no-store' }, 12_000) as { data?: { used?: unknown; limit?: unknown } };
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
    const json = await requestAiJson(`${API_BASE}/${id}/draft`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ tone, ai })
    }).finally(() => { if (ai.mode === 'free') aiSettings.notifyUsageUpdated(); }) as { data?: FollowUpDraft };
    if (!json?.data || typeof json.data.subject !== 'string' || typeof json.data.body !== 'string' || !json.data.subject.trim() || !json.data.body.trim() || typeof json.data.threadId !== 'string' || typeof json.data.isAiGenerated !== 'boolean') {
      throw new Error('The provider returned an invalid draft. Your current text has been kept.');
    }
    return json.data as FollowUpDraft;
    })().finally(() => { pendingDrafts.delete(key); });
    pendingDrafts.set(key, request);
    return request;
  },

  async dismiss(id: string, snoozeDays = 7, expectedVersion?: number): Promise<{ nextFollowUpDate: string; version: number }> {
    const res = await fetch(`${API_BASE}/${id}/dismiss`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ snoozeDays, expectedVersion })
    });
    const json = await res.json().catch(() => ({})) as { data?: { nextFollowUpDate?: string; version?: number }; error?: string };
    if (!res.ok) throw new Error(json.error || 'Unable to snooze this follow-up. Please try again.');
    const date = json.data?.nextFollowUpDate;
    const version = json.data?.version;
    if (!date || !Number.isFinite(Date.parse(date)) || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) throw new Error('Could not confirm the new reminder date. Refresh and try again.');
    return { nextFollowUpDate: date, version };
  },

  async markSent(id: string, draftBody: string, requestId: string, expectedFollowUpCount: number, expectedVersion?: number): Promise<void> {
    const res = await fetch(`${API_BASE}/${id}/sent`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ draftBody, requestId, expectedFollowUpCount, expectedVersion })
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({})) as { error?: string; message?: string };
      throw new Error(json.message || json.error || 'Unable to log this follow-up. Please try again.');
    }
  }
};

export default followupsApi;
