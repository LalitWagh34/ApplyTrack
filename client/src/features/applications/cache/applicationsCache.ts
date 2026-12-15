import type { Application, ApplicationListResult } from '../types/application.types.js';

const CACHE_PREFIX = 'applytrack_applications:v1:';
const LEGACY_CACHE_KEY = 'applytrack_applications';
const STATUSES = ['APPLIED', 'OA_TEST', 'INTERVIEW', 'OFFER', 'REJECTED', 'GHOSTED'];
const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH'];

export interface ApplicationCacheSession {
  userId: string;
  token: string;
  generation: number;
  revision: number;
}

type CacheStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isApplication(value: unknown): value is Application {
  if (!isRecord(value)) return false;
  if (value.emailThreads !== undefined && (!Array.isArray(value.emailThreads) || !value.emailThreads.every(link =>
    isRecord(link) && typeof link.threadId === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(link.threadId)
    && typeof link.createdAt === 'string' && Number.isFinite(Date.parse(link.createdAt))))) return false;
  if (value.version !== undefined && (!Number.isSafeInteger(value.version) || Number(value.version) < 0)) return false;
  if (typeof value.id !== 'string' || typeof value.companyName !== 'string'
    || typeof value.roleTitle !== 'string' || typeof value.appliedDate !== 'string'
    || typeof value.status !== 'string' || !STATUSES.includes(value.status)
    || typeof value.priority !== 'string' || !PRIORITIES.includes(value.priority)
    || typeof value.followUpCount !== 'number' || !Number.isFinite(value.followUpCount)
    || typeof value.hasReply !== 'boolean') return false;

  for (const field of ['companyDomain', 'location', 'salaryRange', 'jobUrl', 'source', 'stageDueDate', 'assessmentSubmittedAt', 'interviewCompletedAt', 'interviewFollowUpAt', 'nextFollowUpDate', 'lastInboundDate', 'gmailThreadId', 'notes']) {
    if (value[field] !== undefined && value[field] !== null && typeof value[field] !== 'string') return false;
  }
  if (value.timeline !== undefined && (!Array.isArray(value.timeline) || !value.timeline.every(event =>
    isRecord(event) && typeof event.id === 'string' && typeof event.eventType === 'string'
    && typeof event.description === 'string' && typeof event.createdAt === 'string'
    && (event.metadata === undefined || isRecord(event.metadata))
  ))) return false;
  return true;
}

export function isApplicationListResult(value: unknown): value is ApplicationListResult {
  return isRecord(value) && Array.isArray(value.applications) && value.applications.every(isApplication)
    && typeof value.totalCount === 'number' && Number.isInteger(value.totalCount) && value.totalCount >= 0;
}

// The JWT claim selects a local cache only. The backend still authenticates
// every request; decoding this claim never grants access to server data.
export function getCacheUserId(token: string): string | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload: unknown = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (!isRecord(payload) || typeof payload.userId !== 'string' || !payload.userId) return null;
    if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) return null;
    return payload.userId;
  } catch {
    return null;
  }
}

export function createApplicationsCache(getStorage: () => CacheStorage = () => localStorage) {
  let generation = 0;
  const revisions = new Map<string, number>();
  const archivedIds = new Map<string, Set<string>>();
  const cacheKey = (userId: string) => `${CACHE_PREFIX}${encodeURIComponent(userId)}`;

  const getSession = (): ApplicationCacheSession | null => {
    try {
      const token = getStorage().getItem('applytrack_token');
      const userId = token ? getCacheUserId(token) : null;
      return token && userId ? { userId, token, generation, revision: revisions.get(userId) ?? 0 } : null;
    } catch {
      return null;
    }
  };

  const isSameSession = (session: ApplicationCacheSession | null): boolean => {
    const current = getSession();
    return Boolean(session && current && session.token === current.token
      && session.userId === current.userId && session.generation === current.generation);
  };

  const isCurrent = (session: ApplicationCacheSession | null): boolean =>
    isSameSession(session) && session?.revision === getSession()?.revision;

  const read = (session = getSession()): ApplicationListResult | null => {
    if (!session || !isSameSession(session)) return null;
    try {
      const storage = getStorage();
      // The old shared snapshot has no reliable owner and must never be reused.
      storage.removeItem(LEGACY_CACHE_KEY);
      const raw = storage.getItem(cacheKey(session.userId));
      if (!raw) return null;
      const cached: unknown = JSON.parse(raw);
      return isRecord(cached) && cached.version === 1 && cached.userId === session.userId
        && isApplicationListResult(cached.data) ? cached.data : null;
    } catch {
      return null;
    }
  };

  const write = (session: ApplicationCacheSession | null, data: ApplicationListResult): boolean => {
    if (!session || !isCurrent(session) || !isApplicationListResult(data)) return false;
    try {
      getStorage().setItem(cacheKey(session.userId), JSON.stringify({ version: 1, userId: session.userId, data }));
      return true;
    } catch {
      // Private browsing, storage limits, and corrupt storage must not break online use.
      return false;
    }
  };

  const markChanged = (session: ApplicationCacheSession | null): ApplicationCacheSession | null => {
    if (!session || !isSameSession(session)) return null;
    revisions.set(session.userId, (revisions.get(session.userId) ?? 0) + 1);
    return getSession();
  };

  const upsert = (session: ApplicationCacheSession | null, application: Application): void => {
    if (!isApplication(application)) return;
    const current = markChanged(session);
    const cached = read(current);
    if (!current || !cached) return;
    if (archivedIds.get(current.userId)?.has(application.id)) return;
    const exists = cached.applications.some(item => item.id === application.id);
    const applications = exists
      ? cached.applications.map(item => item.id === application.id
        ? (item.version ?? -1) > (application.version ?? -1) ? item : application
        : item)
      : [application, ...cached.applications];
    applications.sort((a, b) => Date.parse(b.appliedDate) - Date.parse(a.appliedDate));
    write(current, { applications, totalCount: cached.totalCount + (exists ? 0 : 1) });
  };

  const remove = (session: ApplicationCacheSession | null, ids: string[]): void => {
    const current = markChanged(session);
    if (current) archivedIds.set(current.userId, new Set([...(archivedIds.get(current.userId) || []), ...ids]));
    const cached = read(current);
    if (!current || !cached) return;
    const removedIds = new Set(ids);
    const applications = cached.applications.filter(item => !removedIds.has(item.id));
    write(current, {
      applications,
      totalCount: Math.max(0, cached.totalCount - (cached.applications.length - applications.length))
    });
  };

  const clear = (): void => {
    // Invalidate in-flight responses even if browser storage is unavailable.
    generation++;
    revisions.clear();
    archivedIds.clear();
    try {
      const storage = getStorage();
      const keys: string[] = [LEGACY_CACHE_KEY];
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (key?.startsWith(CACHE_PREFIX)) keys.push(key);
      }
      for (const key of keys) storage.removeItem(key);
    } catch {
      // Cache cleanup is best effort; account/session checks still prevent reuse.
    }
  };

  return { getSession, isSameSession, isCurrent, read, write, upsert, remove, markChanged, clear };
}

export const applicationsCache = createApplicationsCache();
