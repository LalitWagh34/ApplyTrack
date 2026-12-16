/**
 * Applications API Client
 */
import { Application, ApplicationListResult, ApplicationStatus, PriorityLevel } from '../types/application.types.js';
import { API_ENDPOINTS } from '../../../config/api.config.js';
import { applicationsCache, isApplicationListResult } from '../cache/applicationsCache.js';

const API_BASE = API_ENDPOINTS.APPLICATIONS;
const pendingLists = new Map<string, Promise<ApplicationListResult>>();
export interface ApplicationListReadState { source: 'server' | 'cache'; verifiedAt: string | null; failedRefresh: boolean }
let lastRead: { token: string; generation: number; state: ApplicationListReadState } | null = null;

function filterCachedApplications(cached: ApplicationListResult, filters?: { status?: string; search?: string }): ApplicationListResult {
  if (!filters?.status && !filters?.search) return cached;
  const query = filters?.search?.toLowerCase();
  const applications = cached.applications.filter(application =>
    (!filters?.status || application.status === filters.status)
    && (!query || [application.companyName, application.roleTitle, application.notes || '']
      .some(value => value.toLowerCase().includes(query)))
  );
  return { applications, totalCount: applications.length };
}

function getAuthHeaders(json = true): HeadersInit {
  const token = localStorage.getItem('applytrack_token');
  return {
    ...(json && { 'Content-Type': 'application/json' }),
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

export interface GmailSyncResult {
  syncedCount: number;
  message: string;
  completedAt: string | null;
  nextAutoSyncAt?: string | null;
  skipped?: boolean;
  partial?: boolean;
  hasMore?: boolean;
  failedCount?: number;
  scannedCount?: number;
  needsReview?: boolean;
  unmatchedCount?: number;
  createdCount?: number;
  statusChangedCount?: number;
  linkedCount?: number;
  replyCount?: number;
  failures?: Array<{ category: string; count: number; message: string }>;
  reason?: 'cooldown' | 'busy';
}
const pendingSyncs = new Map<string, Promise<GmailSyncResult>>();

export class ApplicationConflictError extends Error {
  constructor(readonly currentApplication: Application | null) {
    super('This application changed while you were editing it. Review the latest values before saving again.');
    this.name = 'ApplicationConflictError';
  }
}

async function readMutation(res: Response, id: string, session: ReturnType<typeof applicationsCache.getSession>): Promise<Application> {
  if (!applicationsCache.isSameSession(session)) throw new Error('Account changed while saving applications');
  const json = await res.json() as { data: Application; message?: string; error?: string; code?: string };
  if (!applicationsCache.isSameSession(session)) throw new Error('Account changed while saving applications');
  if (!res.ok && res.status === 409 && json.code === 'APPLICATION_CONFLICT') {
    const latest = await applicationsApi.getById(id);
    if (!applicationsCache.isSameSession(session)) throw new Error('Account changed while saving applications');
    if (latest) applicationsCache.upsert(session, latest);
    const cached = applicationsCache.read(session)?.applications.find(application => application.id === id);
    throw new ApplicationConflictError(latest && cached && (cached.version ?? -1) > (latest.version ?? -1) ? cached : latest);
  }
  if (!res.ok) throw new Error(json.message || json.error || 'Failed to update application');
  if (!applicationsCache.isSameSession(session)) throw new Error('Account changed while saving applications');
  applicationsCache.upsert(session, json.data);
  const cached = applicationsCache.read(session)?.applications.find(application => application.id === id);
  return cached && (cached.version ?? -1) > (json.data.version ?? -1) ? cached : json.data;
}

export const applicationsApi = {
  getListReadState(): ApplicationListReadState | null {
    const session = applicationsCache.getSession();
    return session && lastRead?.token === session.token && lastRead.generation === session.generation ? lastRead.state : null;
  },
  list(filters?: { status?: string; search?: string }): Promise<ApplicationListResult> {
    const session = applicationsCache.getSession();
    const params = new URLSearchParams();
    if (filters?.status) params.append('status', filters.status);
    if (filters?.search) params.append('search', filters.search);

    const requestKey = JSON.stringify([session?.token, session?.generation, session?.revision, params.toString()]);
    const pending = pendingLists.get(requestKey);
    if (pending) return pending;

    let allowCachedFallback = true;
    const request = (async (): Promise<ApplicationListResult> => {
      try {
        const res = await fetch(`${API_BASE}?${params.toString()}`, { headers: getAuthHeaders(), cache: 'no-store' });
        if (!applicationsCache.isSameSession(session)) throw new Error('Account changed while loading applications');
        if (!res.ok) {
          allowCachedFallback = res.status !== 401 && res.status !== 403;
          throw new Error('Unable to load applications');
        }
        const json = await res.json() as { data?: unknown };
        if (!isApplicationListResult(json.data)) throw new Error('Invalid applications response');
        if (!applicationsCache.isCurrent(session)) throw new Error('Applications changed while loading');
        if (!filters?.status && !filters?.search) {
          applicationsCache.write(session, json.data);
          if (session) lastRead = { token: session.token, generation: session.generation, state: { source: 'server', verifiedAt: new Date().toISOString(), failedRefresh: false } };
        }
        return json.data;
      } catch (error: unknown) {
        const cached = allowCachedFallback && applicationsCache.isCurrent(session) ? applicationsCache.read(session) : null;
        if (cached) {
          if (session && !filters?.status && !filters?.search) {
            const verifiedAt = lastRead?.token === session.token && lastRead.generation === session.generation ? lastRead.state.verifiedAt : null;
            lastRead = { token: session.token, generation: session.generation, state: { source: 'cache', verifiedAt, failedRefresh: true } };
          }
          return filterCachedApplications(cached, filters);
        }
        throw error;
      }
    })().finally(() => { pendingLists.delete(requestKey); });
    pendingLists.set(requestKey, request);
    return request;
  },

  async getMetrics(): Promise<Record<string, number>> {
    const res = await fetch(`${API_BASE}/metrics`, {
      headers: getAuthHeaders()
    });
    const json = await res.json();
    return json.data || {};
  },

  async getById(id: string): Promise<Application | null> {
    const session = applicationsCache.getSession();
    const res = await fetch(`${API_BASE}/${id}`, {
      headers: getAuthHeaders(), cache: 'no-store'
    });
    if (!applicationsCache.isSameSession(session)) throw new Error('Account changed while loading applications');
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('Unable to load the latest application');
    const json = await res.json() as { data?: Application };
    if (!applicationsCache.isSameSession(session)) throw new Error('Account changed while loading applications');
    return json.data || null;
  },

  async create(data: {
    appliedDate?: string;
    companyName: string;
    roleTitle: string;
    companyDomain?: string;
    jobUrl?: string;
    location?: string;
    salaryRange?: string;
    priority?: PriorityLevel;
    notes?: string;
    source?: string;
    status?: ApplicationStatus;
    stageDueDate?: string;
  }): Promise<Application> {
    const session = applicationsCache.getSession();
    const res = await fetch(API_BASE, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    const json = await res.json() as { data: Application; message?: string; error?: string };
    if (!res.ok) {
      throw new Error(json.message || json.error || `Server error (${res.status}): Failed to create application`);
    }
    applicationsCache.upsert(session, json.data);
    return json.data;
  },

  async updateStatus(id: string, status: ApplicationStatus, expectedVersion?: number): Promise<Application> {
    const session = applicationsCache.getSession();
    const res = await fetch(`${API_BASE}/${id}/status`, {
      method: 'PATCH',
      headers: getAuthHeaders(),
      body: JSON.stringify({ status, expectedVersion })
    });
    return readMutation(res, id, session);
  },

  async update(id: string, data: Partial<Application> & { expectedVersion?: number; assessmentSubmission?: 'submit' | 'undo'; interviewProgress?: import('../types/application.types.js').InterviewProgress }): Promise<Application> {
    const session = applicationsCache.getSession();
    const res = await fetch(`${API_BASE}/${id}`, {
      method: 'PATCH',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    return readMutation(res, id, session);
  },

  async archive(id: string): Promise<void> {
    const session = applicationsCache.getSession();
    const res = await fetch(`${API_BASE}/${id}`, {
      method: 'DELETE',
      headers: getAuthHeaders(false)
    });
    if (!res.ok) throw new Error('Failed to archive application');
    applicationsCache.remove(session, [id]);
  },

  async batchArchive(ids: string[]): Promise<{ count: number }> {
    const session = applicationsCache.getSession();
    const res = await fetch(`${API_BASE}/batch-delete`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ ids })
    });
    const json = await res.json() as { data?: { count: number }; message?: string; error?: string };
    if (!res.ok) throw new Error(json.message || json.error || 'Failed to archive applications');
    applicationsCache.remove(session, ids);
    return json.data || { count: 0 };
  },

  syncGmail(trigger: 'manual' | 'auto' = 'manual'): Promise<GmailSyncResult> {
    const session = applicationsCache.getSession();
    const key = JSON.stringify([localStorage.getItem('applytrack_token'), session?.generation, trigger]);
    const pending = pendingSyncs.get(key);
    if (pending) return pending;
    const request = (async (): Promise<GmailSyncResult> => {
    const res = await fetch(`${API_BASE}/sync-gmail${trigger === 'auto' ? '/auto' : ''}`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({})
    });
    const json = await res.json() as {
      data?: GmailSyncResult;
      message?: string;
      error?: string;
    };
    if (!res.ok) {
      throw new Error(json.message || json.error || `Server error (${res.status}): Failed to sync Gmail`);
    }
    // The caller refreshes the list after sync. Prevent an older list request
    // from replacing that refresh, while retaining the last snapshot offline.
    if (session && !applicationsCache.isSameSession(session)) throw new Error('Account changed during Gmail sync.');
    if (!json.data) throw new Error('Gmail sync returned an invalid response.');
    if (!json.data.skipped) applicationsCache.markChanged(session);
    return json.data;
    })().finally(() => { pendingSyncs.delete(key); });
    pendingSyncs.set(key, request);
    return request;
  }
};

export default applicationsApi;
