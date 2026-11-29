import { z } from 'zod';

export function normalizeJobUrl(value: string): string {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an http:// or https:// job URL without credentials.');
  url.hash = '';
  url.hostname = url.hostname.replace(/^www\./, '').toLowerCase();
  // Snapshot keys before deletion so adjacent tracking parameters are not skipped.
  for (const key of Array.from(url.searchParams.keys())) if (/^utm_/i.test(key) || /^(fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.toString();
}
const nullableText = (max: number) => z.string().trim().max(max).nullable().optional();
export const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a valid date.').refine(value => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Choose a valid date.');
const jobUrl = nullableText(2048).refine(value => { if (!value) return true; try { normalizeJobUrl(value); return true; } catch { return false; } }, 'Enter a full http:// or https:// job URL without credentials.');
const fields = {
  companyName: z.string().trim().min(1, 'Company is required.').max(200),
  roleTitle: z.string().trim().min(1, 'Role is required.').max(300),
  location: nullableText(300), salaryRange: nullableText(200), jobUrl,
  jobDescription: nullableText(20000), notes: nullableText(5000),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
  deadline: calendarDate.nullable().optional(), allowDuplicate: z.boolean().optional()
};
export const savedJobCreateSchema = z.object({ ...fields, createRequestId: z.string().uuid() }).strict();
export const savedJobUpdateSchema = z.object(fields).partial().strict();
export const savedJobApplySchema = z.object({ appliedDate: calendarDate, allowDuplicate: z.boolean().optional() }).strict();
export const savedJobLinkSchema = z.object({ applicationId: z.string().uuid() }).strict();
export type SavedJobInput = z.infer<typeof savedJobCreateSchema>;
export type SavedJobUpdate = z.infer<typeof savedJobUpdateSchema>;
