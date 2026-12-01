import { normalizeJobUrl } from '../modules/saved-jobs/saved-jobs.schemas.js';

export interface OpportunityIdentity { companyName: string; roleTitle: string; jobUrl?: string | null; appliedDate?: Date }
export interface OpportunityCandidate extends OpportunityIdentity { id: string; gmailThreadId?: string | null }
export interface OpportunityMatch { id: string; confidence: 'exact' | 'possible'; reason: 'url' | 'company-role' | 'company' }
export const APPLICATION_MATCH_WINDOW_MS = 7 * 86_400_000;
export function jobPostingUrl(text: string): string | null {
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const parsed = urlIdentity(match[0].replace(/[),.;]+$/, ''));
    if (parsed && (parsed.reference || /\/(?:jobs?|careers|positions|requisitions|apply)(?:\/|$)/i.test(new URL(parsed.normalized).pathname))) return parsed.normalized;
  }
  return null;
}
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function companyIdentity(value: string): string {
  return normalize(value.replace(/\.(?:com|io|ai|co|in|org|net)$/i, '')).replace(/(?:\s+(?:inc|incorporated|llc|ltd|limited|pvt|private))+$/, '');
}
export function roleIdentity(value: string, companyName = ''): string {
  let result = normalize(value).replace(/^(?:re\s+)?(?:job application|application|applying)(?:\s+(?:for|as|the))?\s+/, '')
    .replace(/\bfront end\b/g, 'frontend').replace(/\bback end\b/g, 'backend').replace(/\bfull stack\b/g, 'fullstack')
    .replace(/\b(?:software development engineer|sde|swe)\b/g, 'software engineer').replace(/\bsr\b/g, 'senior').replace(/\bjr\b/g, 'junior');
  const suffix = ` at ${normalize(companyName)}`;
  if (companyName && result.endsWith(suffix)) result = result.slice(0, -suffix.length);
  return result.trim();
}
export function knownOpportunityRole(value: string): boolean {
  return Boolean(value && !['role not specified', 'role via linkedin', 'application via cold email', 'unknown', 'unspecified'].includes(value));
}
function urlIdentity(value?: string | null): { normalized: string; host: string; reference: string | null } | null {
  if (!value) return null;
  try {
    const normalized = normalizeJobUrl(value); const url = new URL(normalized);
    if (/(?:^|\.)(?:x\.com|twitter\.com|t\.co|facebook\.com|fb\.com)$/i.test(url.hostname)) return null;
    const query = [...url.searchParams].find(([key]) => /^(?:job_?id|gh_jid|requisition_?id|req_?id|jid)$/i.test(key))?.[1];
    const route = url.pathname.match(/\/(?:jobs?|positions|requisitions)\/(?:view\/)?([a-z0-9_-]+)(?:\/|$)/i)?.[1];
    const reference = query || (route && !/^(?:search|apply|openings|all)$/i.test(route) ? route : null);
    return { normalized, host: url.hostname, reference };
  } catch { return null; }
}
export function matchOpportunityApplications(candidates: ReadonlyArray<OpportunityCandidate>, target: OpportunityIdentity): OpportunityMatch[] {
  const company = companyIdentity(target.companyName), role = roleIdentity(target.roleTitle, target.companyName), targetUrl = urlIdentity(target.jobUrl);
  if (!company) return [];
  return candidates.flatMap<OpportunityMatch>(candidate => {
    if (companyIdentity(candidate.companyName) !== company) return [];
    const otherRole = roleIdentity(candidate.roleTitle, candidate.companyName), url = urlIdentity(candidate.jobUrl);
    if (targetUrl && url && targetUrl.host === url.host && targetUrl.reference && url.reference && targetUrl.reference !== url.reference) return [];
    const roleKnown = knownOpportunityRole(role), otherKnown = knownOpportunityRole(otherRole);
    const sameRole = roleKnown && otherKnown && role === otherRole;
    const sameUrl = Boolean(targetUrl && url && targetUrl.normalized === url.normalized);
    const dateKnown = target.appliedDate && candidate.appliedDate && Number.isFinite(target.appliedDate.getTime()) && Number.isFinite(candidate.appliedDate.getTime());
    if (dateKnown && Math.abs(target.appliedDate!.getTime() - candidate.appliedDate!.getTime()) > APPLICATION_MATCH_WINDOW_MS) return [];
    if (roleKnown && otherKnown && !sameRole) {
      const generic = new Set(['engineer', 'developer', 'intern', 'manager', 'senior', 'junior', 'software']);
      const overlap = otherRole.split(' ').some(token => token.length >= 3 && !generic.has(token) && role.split(' ').includes(token));
      return sameUrl || overlap ? [{ id: candidate.id, confidence: 'possible' as const, reason: 'company-role' as const }] : [];
    }
    if (sameUrl) return [{ id: candidate.id, confidence: 'exact' as const, reason: 'url' as const }];
    if (sameRole) return [{ id: candidate.id, confidence: dateKnown && !(targetUrl && url && targetUrl.normalized !== url.normalized) ? 'exact' as const : 'possible' as const, reason: 'company-role' as const }];
    return [{ id: candidate.id, confidence: 'possible' as const, reason: 'company' as const }];
  });
}
