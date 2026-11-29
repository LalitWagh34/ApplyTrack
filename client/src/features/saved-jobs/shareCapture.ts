export interface SharedOpportunity { companyName: string; roleTitle: string; jobUrl: string; source?: string; companyDomain?: string }
const key = 'applytrack_pending_opportunity';
export const shareCapture = {
  keep(kind: 'saved' | 'application', fields: SharedOpportunity): void {
    try { sessionStorage.setItem(key, JSON.stringify({ kind, fields, expiresAt: Date.now() + 30 * 60_000 })); } catch { /* In-memory sharing remains available. */ }
  },
  read(): { kind: 'saved' | 'application'; fields: SharedOpportunity } | null {
    try {
      const value = JSON.parse(sessionStorage.getItem(key) || 'null') as { kind?: unknown; fields?: Record<string, unknown>; expiresAt?: unknown } | null;
      if (!value || (value.kind !== 'saved' && value.kind !== 'application') || typeof value.expiresAt !== 'number' || value.expiresAt <= Date.now() || value.expiresAt > Date.now() + 30 * 60_000 || !value.fields) return null;
      const fields = value.fields;
      if (typeof fields.companyName !== 'string' || typeof fields.roleTitle !== 'string' || typeof fields.jobUrl !== 'string') return null;
      return { kind: value.kind, fields: { companyName: fields.companyName.slice(0, 200), roleTitle: fields.roleTitle.slice(0, 300), jobUrl: fields.jobUrl.slice(0, 2048), ...(typeof fields.source === 'string' && { source: fields.source.slice(0, 100) }), ...(typeof fields.companyDomain === 'string' && { companyDomain: fields.companyDomain.slice(0, 255) }) } };
    } catch { return null; }
  },
  clear(): void { try { sessionStorage.removeItem(key); } catch { /* Storage unavailable. */ } }
};
