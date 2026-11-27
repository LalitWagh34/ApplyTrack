/**
 * Follow-Ups API Client
 */
import { PendingFollowUp, FollowUpDraft } from '../types/followup.types.js';
import { API_ENDPOINTS } from '../../../config/api.config.js';
import { aiSettings } from '../../ai/aiSettings.js';

const API_BASE = API_ENDPOINTS.FOLLOWUPS;
const pendingDrafts = new Map<string, Promise<FollowUpDraft>>();

function getAuthHeaders(): HeadersInit {
  const token = localStorage.getItem('applytrack_token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

export const followupsApi = {
  async getPending(): Promise<PendingFollowUp[]> {
    const res = await fetch(`${API_BASE}/pending`, {
      headers: getAuthHeaders()
    });
    const json = await res.json();
    return json.data || [];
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
    const json = await res.json();
    if (!json?.data) {
      throw new Error('No draft data returned');
    }
    return json.data as FollowUpDraft;
    })().finally(() => { pendingDrafts.delete(key); });
    pendingDrafts.set(key, request);
    return request;
  },

  async dismiss(id: string, snoozeDays = 7): Promise<void> {
    await fetch(`${API_BASE}/${id}/dismiss`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ snoozeDays })
    });
  },

  async markSent(id: string, draftBody?: string): Promise<void> {
    await fetch(`${API_BASE}/${id}/sent`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ draftBody })
    });
  }
};

export default followupsApi;
