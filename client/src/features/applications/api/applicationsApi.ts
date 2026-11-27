/**
 * Applications API Client
 */
import { Application, ApplicationListResult, ApplicationStatus, PriorityLevel } from '../types/application.types.js';
import { API_ENDPOINTS } from '../../../config/api.config.js';
import { applicationsCache, isApplicationListResult } from '../cache/applicationsCache.js';

const API_BASE = API_ENDPOINTS.APPLICATIONS;
const pendingLists = new Map<string, Promise<ApplicationListResult>>();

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

function getAuthHeaders(): HeadersInit {
  const token = localStorage.getItem('applytrack_token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

export const applicationsApi = {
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
        if (!filters?.status && !filters?.search) applicationsCache.write(session, json.data);
        return json.data;
      } catch (error: unknown) {
        const cached = allowCachedFallback && applicationsCache.isCurrent(session) ? applicationsCache.read(session) : null;
        if (cached) return filterCachedApplications(cached, filters);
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
    const res = await fetch(`${API_BASE}/${id}`, {
      headers: getAuthHeaders()
    });
    const json = await res.json();
    return json.data || null;
  },

  async create(data: {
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

  async updateStatus(id: string, status: ApplicationStatus): Promise<Application> {
    const session = applicationsCache.getSession();
    const res = await fetch(`${API_BASE}/${id}/status`, {
      method: 'PATCH',
      headers: getAuthHeaders(),
      body: JSON.stringify({ status })
    });
    const json = await res.json() as { data: Application; message?: string; error?: string };
    if (!res.ok) throw new Error(json.message || json.error || 'Failed to update application status');
    applicationsCache.upsert(session, json.data);
    return json.data;
  },

  async update(id: string, data: Partial<Application>): Promise<Application> {
    const session = applicationsCache.getSession();
    const res = await fetch(`${API_BASE}/${id}`, {
      method: 'PATCH',
      headers: getAuthHeaders(),
      body: JSON.stringify(data)
    });
    const json = await res.json() as { data: Application; message?: string; error?: string };
    if (!res.ok) throw new Error(json.message || json.error || 'Failed to update application');
    applicationsCache.upsert(session, json.data);
    return json.data;
  },

  async archive(id: string): Promise<void> {
    const session = applicationsCache.getSession();
    const res = await fetch(`${API_BASE}/${id}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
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

  async syncGmail(): Promise<{ syncedCount: number; message: string; completedAt: string }> {
    const session = applicationsCache.getSession();
    const res = await fetch(`${API_BASE}/sync-gmail`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({})
    });
    const json = await res.json() as {
      data?: { syncedCount: number; message: string; completedAt: string };
      message?: string;
      error?: string;
    };
    if (!res.ok) {
      throw new Error(json.message || json.error || `Server error (${res.status}): Failed to sync Gmail`);
    }
    // The caller refreshes the list after sync. Prevent an older list request
    // from replacing that refresh, while retaining the last snapshot offline.
    applicationsCache.markChanged(session);
    return json.data || { syncedCount: 0, message: json.message || 'Sync complete', completedAt: '' };
  }
};

export default applicationsApi;
