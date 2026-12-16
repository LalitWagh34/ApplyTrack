import { API_ENDPOINTS } from '../../config/api.config.js';
import { applicationsCache } from '../applications/cache/applicationsCache.js';
import { savedJobsCache } from './savedJobsCache.js';
import { isSavedJobMatch, isSavedJobSummary, SavedJob, SavedJobInput, SavedJobMatch, SavedJobSummary } from './savedJobs.types.js';
import { isJobPreview, JobPreview, isJobAiPreview, JobAiPreview } from './jobCapture.js';
import { aiSettings } from '../ai/aiSettings.js';

export class SavedJobsApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly matches: SavedJobMatch[] = []) { super(message); }
}
type Snapshot = ReturnType<typeof savedJobsCache.capture>;
const pendingLists = new Map<string, Promise<SavedJobSummary[]>>();
async function request<T>(path: string, method = 'GET', body?: unknown, snapshot: Snapshot = savedJobsCache.capture(), signal?: AbortSignal): Promise<T> {
  if (!snapshot) throw new SavedJobsApiError('Sign in to manage saved jobs.', 401);
  const response = await fetch(`${API_ENDPOINTS.SAVED_JOBS}${path}`, { method, cache: 'no-store', signal,
    headers: { Authorization: `Bearer ${snapshot.session.token}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  const result = await response.json() as { data?: T; error?: string; matches?: unknown };
  if (!savedJobsCache.sameSession(snapshot)) throw new SavedJobsApiError('Account changed. Please try again.', 409);
  if (!response.ok) throw new SavedJobsApiError(result.error || 'Unable to update saved jobs.', response.status,
    Array.isArray(result.matches) ? result.matches.filter(isSavedJobMatch) : []);
  if (result.data === undefined) throw new SavedJobsApiError('Saved Jobs returned an invalid response.', 502);
  return result.data;
}
async function mutate<T>(path: string, method: string, body?: unknown): Promise<T> {
  const snapshot = savedJobsCache.capture();
  const result = await request<T>(path, method, body, snapshot);
  if (!savedJobsCache.sameSession(snapshot)) throw new SavedJobsApiError('Account changed. Please try again.', 409);
  if ((path.endsWith('/apply') || path.endsWith('/link')) && snapshot) applicationsCache.markChanged(snapshot.session);
  savedJobsCache.invalidate();
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('applytrack-saved-jobs-changed', { detail: snapshot?.session.userId }));
  return result;
}
export const savedJobsApi = {
  async preview(jobUrl: string, signal?: AbortSignal): Promise<JobPreview> {
    const snapshot = savedJobsCache.capture();
    const abort = new AbortController();
    let timedOut = false;
    const cancel = () => abort.abort();
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(() => { timedOut = true; abort.abort(); }, 20_000);
    try {
      const result = await request<unknown>('/preview', 'POST', { jobUrl }, snapshot, abort.signal);
      if (!isJobPreview(result)) throw new SavedJobsApiError('The job details could not be read.', 502);
      return result;
    } catch (error: unknown) {
      if (signal?.aborted || !savedJobsCache.sameSession(snapshot)) throw error;
      if (timedOut) throw new SavedJobsApiError('Getting job details took too long. Try again later.', 408);
      if (error instanceof SavedJobsApiError) throw error;
      throw new SavedJobsApiError('The lookup could not reach ApplyTrack. Try again later.', 503);
    } finally { clearTimeout(timeout); signal?.removeEventListener('abort', cancel); }
  },
  async previewTextWithAi(text: string, signal?: AbortSignal): Promise<JobAiPreview> {
    const snapshot = savedJobsCache.capture();
    const ai = aiSettings.get();
    if (ai.mode === 'template') throw new SavedJobsApiError('Choose Shared AI or your own provider in Profile settings, or use the local extractor.', 400);
    const abort = new AbortController(); let timedOut = false;
    const cancel = () => abort.abort();
    if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(() => { timedOut = true; abort.abort(); }, 45000);
    try {
      const result = await request<unknown>('/preview/ai', 'POST', { text, ai, consent: true }, snapshot, abort.signal);
      if (!isJobAiPreview(result)) throw new SavedJobsApiError('AI returned invalid suggestions. Your edits are kept; use local extraction or enter the details.', 502);
      return result;
    } catch (error: unknown) {
      if (signal?.aborted || !savedJobsCache.sameSession(snapshot)) throw error;
      if (timedOut) throw new SavedJobsApiError('AI extraction timed out. Your edits are kept. The request may still use your AI allowance; it will not retry automatically.', 408);
      if (error instanceof SavedJobsApiError) throw error;
      throw new SavedJobsApiError('AI extraction could not reach ApplyTrack. Your edits are kept; use the local extractor.', 503);
    } finally {
      clearTimeout(timeout); signal?.removeEventListener('abort', cancel);
      if (ai.mode === 'free' && savedJobsCache.sameSession(snapshot)) aiSettings.notifyUsageUpdated();
    }
  },
  list(): Promise<SavedJobSummary[]> {
    const snapshot = savedJobsCache.capture();
    const key = JSON.stringify([snapshot?.session.token, snapshot?.revision]);
    const existing = pendingLists.get(key);
    if (existing) return existing;
    const pending = request<unknown>('', 'GET', undefined, snapshot).then(result => {
      if (!Array.isArray(result) || !result.every(isSavedJobSummary)) throw new SavedJobsApiError('Saved Jobs returned an invalid list.', 502);
      if (!savedJobsCache.current(snapshot)) {
        const latest = savedJobsCache.read();
        if (latest && savedJobsCache.sameSession(snapshot)) return latest;
        throw new SavedJobsApiError('Saved jobs changed. Refresh to see the latest list.', 409);
      }
      savedJobsCache.write(snapshot, result);
      return result;
    }).catch(error => {
      if (!(error instanceof SavedJobsApiError) && savedJobsCache.current(snapshot)) {
        const cached = savedJobsCache.read(); if (cached) return cached;
      }
      throw error;
    }).finally(() => { pendingLists.delete(key); });
    pendingLists.set(key, pending); return pending;
  },
  get: (id: string) => request<SavedJob>(`/${encodeURIComponent(id)}`),
  create: (input: SavedJobInput, createRequestId: string) => mutate<SavedJob>('', 'POST', { ...input, createRequestId }),
  update: (id: string, input: SavedJobInput) => mutate<SavedJob>(`/${encodeURIComponent(id)}`, 'PATCH', input),
  archive: (id: string) => mutate<{ archived: boolean }>(`/${encodeURIComponent(id)}`, 'DELETE'),
  apply: (id: string, appliedDate: string, allowDuplicate = false) => mutate<{ applicationId: string; alreadyApplied: boolean }>(`/${encodeURIComponent(id)}/apply`, 'POST', { appliedDate, allowDuplicate }),
  link: (id: string, applicationId: string) => mutate<{ applicationId: string; alreadyApplied: boolean }>(`/${encodeURIComponent(id)}/link`, 'POST', { applicationId }),
  export: () => request<SavedJob[]>('/export')
};
