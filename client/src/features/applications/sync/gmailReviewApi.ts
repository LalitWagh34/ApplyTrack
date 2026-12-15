import { API_ENDPOINTS } from '../../../config/api.config.js';
import { applicationsCache } from '../cache/applicationsCache.js';

export interface GmailReviewItem {
  direction?: 'sent' | 'received'; threadId?: string;
  id: string; subject: string; from: string; snippet: string; receivedAt: string | null; expiresAt: string;
  detectedStage: string | null; companyName: string; roleTitle: string; suggestedApplicationId: string | null; error: string | null;
  recovery?: boolean;
  reason?: 'status' | 'possible_duplicate' | 'unknown_company';
}
export interface GmailReviewPage { items: GmailReviewItem[]; total: number; offset: number; hasMore: boolean }
export const GMAIL_REVIEW_STAGES = ['APPLIED', 'OA_TEST', 'INTERVIEW', 'OFFER', 'REJECTED'] as const;
export type GmailConfirmedStage = typeof GMAIL_REVIEW_STAGES[number];
export function isGmailConfirmedStage(value: string): value is GmailConfirmedStage { return GMAIL_REVIEW_STAGES.some(stage => stage === value); }
export type GmailReviewAction = { action: 'ignore' } | { action: 'link'; applicationId: string; confirmedStage?: GmailConfirmedStage }
  | { action: 'create'; companyName: string; roleTitle: string; appliedDate: string; confirmedStage?: GmailConfirmedStage; separateApplicationConfirmed?: boolean };
export interface GmailReviewResolution { resolved: boolean; applicationId: string | null; stageApplied: boolean; message: string }
const previews = new Map<number, { expiresAt: number; revision: number; data: GmailReviewPage }>();
const pending = new Map<number, Promise<GmailReviewPage>>();
const expiryTimers = new Map<number, ReturnType<typeof setTimeout>>();
let owner = '';
let generation = 0;
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function validPage(value: unknown): value is GmailReviewPage {
  if (!record(value) || !Number.isInteger(value.total) || Number(value.total) < 0 || Number(value.total) > 500 || !Number.isInteger(value.offset) || typeof value.hasMore !== 'boolean' || !Array.isArray(value.items) || value.items.length > 10) return false;
  return value.items.every(item => record(item) && ['id', 'subject', 'from', 'snippet', 'expiresAt', 'companyName', 'roleTitle'].every(key => typeof item[key] === 'string')
    && (item.direction === undefined || item.direction === 'sent' || item.direction === 'received')
    && (item.threadId === undefined || typeof item.threadId === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(item.threadId))
    && /^[a-zA-Z0-9_-]{1,200}$/.test(String(item.id)) && Number.isFinite(Date.parse(String(item.expiresAt)))
    && (item.receivedAt === null || typeof item.receivedAt === 'string' && Number.isFinite(Date.parse(item.receivedAt)))
    && (item.detectedStage === null || typeof item.detectedStage === 'string')
    && (item.suggestedApplicationId === null || typeof item.suggestedApplicationId === 'string') && (item.error === null || typeof item.error === 'string'));
}
function session() {
  const current = applicationsCache.getSession();
  if (!current) { gmailReviewApi.clearCache(); throw new Error('Sign in to review Gmail.'); }
  const key = `${current.userId}:${current.token}:${current.generation}`;
  if (owner !== key) { gmailReviewApi.clearCache(); owner = key; }
  return current;
}
async function responseData(response: Response): Promise<unknown> {
  let body: unknown;
  try { body = await response.json(); } catch { throw new Error('Gmail review is unavailable right now. Please try again.'); }
  if (!response.ok || !record(body) || body.success !== true) throw new Error(record(body) && typeof body.error === 'string' ? body.error : record(body) && typeof body.message === 'string' ? body.message : 'Unable to complete Gmail review. Please retry.');
  return body.data;
}

export const gmailReviewApi = {
  clearCache() { generation++; previews.clear(); pending.clear(); for (const timer of expiryTimers.values()) clearTimeout(timer); expiryTimers.clear(); owner = ''; },
  list(offset = 0, force = false): Promise<GmailReviewPage> {
    const current = session(); const epoch = generation;
    if (force) previews.delete(offset);
    if (!Number.isInteger(offset) || offset < 0 || offset > 500) return Promise.reject(new Error('Invalid review page.'));
    for (const [key, value] of previews) if (value.expiresAt <= Date.now()) previews.delete(key);
    const cached = previews.get(offset);
    if (!force && cached && cached.revision === current.revision) return Promise.resolve(cached.data);
    const inFlight = pending.get(offset); if (inFlight) return inFlight;
    const request = (async () => {
      const response = await fetch(`${API_ENDPOINTS.APPLICATIONS}/gmail-review?offset=${offset}`, { headers: { Authorization: `Bearer ${current.token}` }, cache: 'no-store' });
      const data = await responseData(response);
      if (!applicationsCache.isCurrent(current) || epoch !== generation) throw new Error('Your account or applications changed. Reopen Gmail review.');
      if (!validPage(data)) throw new Error('Gmail returned an invalid review page. Please refresh.');
      if (applicationsCache.isCurrent(current)) {
        while (previews.size >= 5) { const key = previews.keys().next().value; if (key !== undefined) { previews.delete(key); clearTimeout(expiryTimers.get(key)); expiryTimers.delete(key); } }
        clearTimeout(expiryTimers.get(offset));
        previews.set(offset, { expiresAt: Date.now() + 5 * 60_000, revision: current.revision, data });
        expiryTimers.set(offset, setTimeout(() => { previews.delete(offset); expiryTimers.delete(offset); }, 5 * 60_000));
      }
      return data;
    })().finally(() => { if (pending.get(offset) === request) pending.delete(offset); });
    pending.set(offset, request); return request;
  },
  async resolve(id: string, action: GmailReviewAction): Promise<GmailReviewResolution> {
    const current = session(); const epoch = generation;
    if (!/^[a-zA-Z0-9_-]{1,200}$/.test(id)) throw new Error('Invalid email identifier.');
    const response = await fetch(`${API_ENDPOINTS.APPLICATIONS}/gmail-review/${encodeURIComponent(id)}`, { method: 'POST', headers: { Authorization: `Bearer ${current.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(action) });
    const data = await responseData(response);
    if (!applicationsCache.isSameSession(current) || epoch !== generation) throw new Error('Your account changed. Reopen Gmail review.');
    if (!record(data) || data.resolved !== true || typeof data.message !== 'string' || typeof data.stageApplied !== 'boolean' || !(data.applicationId === null || typeof data.applicationId === 'string')) throw new Error('Gmail review could not confirm this action. Refresh before retrying.');
    gmailReviewApi.clearCache(); applicationsCache.markChanged(current);
    return data as unknown as GmailReviewResolution;
  }
};
