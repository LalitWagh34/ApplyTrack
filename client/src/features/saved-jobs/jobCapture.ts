import { safeSavedJobUrl } from './savedJobs.types.js';
import type { SharedOpportunity } from './shareCapture.js';
import type { PriorityLevel } from '../applications/types/application.types.js';

export interface JobFormFields { companyName: string; roleTitle: string; jobUrl: string; location: string; salaryRange: string; deadline: string; priority: PriorityLevel; jobDescription: string; notes: string }
export type JobFieldSuggestions = Partial<Pick<JobFormFields, 'companyName' | 'roleTitle' | 'location' | 'salaryRange' | 'deadline' | 'jobDescription'>>;
export interface JobPreview {
  status: 'extracted' | 'partial' | 'unavailable'; source: 'structured-data' | 'platform-data' | 'page-content' | 'page-title' | 'link'; message: string;
  fields: JobFieldSuggestions & { jobUrl: string };
}
export interface JobAiPreview {
  status: 'extracted' | 'partial'; source: 'ai-text'; message: string; fields: JobFieldSuggestions;
}
export function isJobAiPreview(value: unknown): value is JobAiPreview {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  if (!['extracted', 'partial'].includes(String(item.status)) || item.source !== 'ai-text' || typeof item.message !== 'string' || item.message.length > 1000
    || !item.fields || typeof item.fields !== 'object' || Array.isArray(item.fields)) return false;
  const limits: Record<string, number> = { companyName: 200, roleTitle: 300, location: 300, salaryRange: 200, deadline: 10, jobDescription: 20000 };
  return Object.entries(item.fields).every(([key, field]) => Object.prototype.hasOwnProperty.call(limits, key) && typeof field === 'string' && field.length <= limits[key]);
}
export function isJobPreview(value: unknown): value is JobPreview {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>; const fields = item.fields as Record<string, unknown> | null;
  return ['extracted', 'partial', 'unavailable'].includes(String(item.status)) && ['structured-data', 'platform-data', 'page-content', 'page-title', 'link'].includes(String(item.source))
    && typeof item.message === 'string' && item.message.length <= 1000 && Boolean(fields && typeof fields === 'object' && safeSavedJobUrl(fields.jobUrl))
    && Object.entries({ companyName: 200, roleTitle: 300, location: 300, salaryRange: 200, deadline: 10, jobDescription: 20000 }).every(([key, limit]) => fields?.[key] === undefined || typeof fields[key] === 'string' && fields[key].length <= limit);
}
export function jobPreviewCoverage(fields: JobFieldSuggestions): { found: string[]; missing: string[] } {
  const labels: Record<keyof JobFieldSuggestions, string> = { companyName: 'Company', roleTitle: 'Role', location: 'Location', salaryRange: 'Salary', deadline: 'Deadline', jobDescription: 'Description' };
  const found: string[] = []; const missing: string[] = [];
  for (const key of Object.keys(labels) as Array<keyof JobFieldSuggestions>) (fields[key]?.trim() ? found : missing).push(labels[key]);
  return { found, missing };
}
/** Apply suggestions only to untouched fields; notes and priority are never imported. */
export function mergeJobPreview(current: JobFormFields, preview: { fields: JobFieldSuggestions }, dirty: ReadonlySet<keyof JobFormFields>): JobFormFields {
  const result = { ...current };
  for (const key of ['companyName', 'roleTitle', 'location', 'salaryRange', 'deadline', 'jobDescription'] as const) {
    const value = preview.fields[key]; if (!dirty.has(key) && value) result[key] = value;
  }
  return result;
}
/** A new link must not inherit untouched suggestions from the previous posting. */
export function clearImportedJobFields(current: JobFormFields, imported: Partial<JobFormFields>, dirty: ReadonlySet<keyof JobFormFields>): JobFormFields {
  const result = { ...current };
  for (const key of ['companyName', 'roleTitle', 'location', 'salaryRange', 'deadline', 'jobDescription'] as const) {
    if (!dirty.has(key) && imported[key] && result[key] === imported[key]) result[key] = '';
  }
  return result;
}
export function parseSharedJob({ url = '', text = '', title = '' }: { url?: string; text?: string; title?: string }): SharedOpportunity {
  const firstUrl = (value: string) => {
    const found = value.match(/https?:\/\/[^\s<>"']+/i)?.[0]?.replace(/[.,;!?]+$/, '') || '';
    // Sharing apps often wrap URLs in parentheses; keep parentheses belonging to the URL itself.
    let candidate = found; while (candidate.endsWith(')') && (candidate.match(/\)/g)?.length || 0) > (candidate.match(/\(/g)?.length || 0)) candidate = candidate.slice(0, -1);
    return candidate.length <= 2048 ? safeSavedJobUrl(candidate) || '' : '';
  };
  const jobUrl = firstUrl(url) || firstUrl(text) || firstUrl(title);
  const withoutUrl = (value: string) => value.replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim().replace(/[\s:|–-]+$/, '');
  const cleanTitle = withoutUrl(title).replace(/\s*\|\s*(?:LinkedIn|Indeed|Careers|Jobs).*$/i, '').trim();
  const body = withoutUrl(text);
  const generic = /^(?:check out|view|apply for|look at|i found|job opportunity)/i;
  let roleTitle = generic.test(cleanTitle) ? '' : cleanTitle;
  let companyName = '';
  const candidate = cleanTitle || body;
  const hiring = candidate.match(/^(.+?)\s+(?:is\s+)?hiring\s+(.+)$/i);
  const at = candidate.match(/^(.+?)\s+at\s+(.+)$/i);
  if (hiring) { companyName = hiring[1].trim(); roleTitle = hiring[2].trim(); }
  else if (at && !generic.test(at[1])) { roleTitle = at[1].trim(); companyName = at[2].trim(); }
  if (!companyName) companyName = (body.match(/(?:check out|view)\s+(?:this\s+)?job\s+at\s+(.+)$/i)?.[1] || '').trim();
  return { companyName: companyName.slice(0, 200), roleTitle: roleTitle.slice(0, 300), jobUrl };
}
