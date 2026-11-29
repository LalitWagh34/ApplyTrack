import { calendarDate } from './saved-jobs.schemas.js';

export interface JobPageFields { jobUrl: string; companyName?: string; roleTitle?: string; location?: string; salaryRange?: string; jobDescription?: string; deadline?: string }
export interface JobPagePreview { status: 'extracted' | 'partial' | 'unavailable'; source: 'structured-data' | 'page-title' | 'link'; fields: JobPageFields; message: string }
type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : value ? [value] : [];

function entities(value: string): string {
  const names: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—', bull: '•', hellip: '…', pound: '£', euro: '€' };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (original: string, name: string) => {
    if (!name.startsWith('#')) return names[name.toLowerCase()] ?? original;
    const point = name[1]?.toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '';
  });
}
export function jobPlainText(value: unknown, max = 300): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return entities(String(value).replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\s*(?:br\b[^>]*|\/\s*(?:p|div|li|h[1-6]))\s*>/gi, '\n').replace(/<[^>]*>/g, ''))
    // eslint-disable-next-line no-control-regex -- Remove untrusted control characters while preserving tabs and newlines.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}
function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of tag.matchAll(/([^\s=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) result[match[1].toLowerCase()] = entities(match[2] ?? match[3] ?? match[4]);
  return result;
}
/** Read bounded JSON-LD and page titles only. Never execute page scripts or render remote HTML. */
export function parseJobPage(html: string, jobUrl: string): JobPagePreview {
  const nodes: JsonObject[] = []; let visited = 0;
  const visit = (value: unknown, depth = 0): void => {
    if (++visited > 2000 || depth > 16) return;
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    if (!value || typeof value !== 'object') return;
    const node = object(value); nodes.push(node);
    for (const child of Object.values(node)) if (child && typeof child === 'object') visit(child, depth + 1);
  };
  const document = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const script of document.matchAll(/<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (attributes(script[1]).type?.toLowerCase().split(';')[0].trim() !== 'application/ld+json') continue;
    try { visit(JSON.parse(script[2]) as unknown); } catch { /* Malformed metadata does not discard the shared link. */ }
  }
  const jobs = nodes.filter(node => array(node['@type']).some(type => typeof type === 'string' && /^(?:https?:\/\/schema\.org\/)?JobPosting$/.test(type)));
  if (jobs.length > 1) return { status: 'partial', source: 'link', fields: { jobUrl }, message: 'This page contains several jobs. Use the link to an individual posting, or fill in the details below.' };
  const references = new Map<string, JsonObject>();
  for (const node of nodes) if (typeof node['@id'] === 'string') references.set(node['@id'], { ...references.get(node['@id']), ...node });
  const resolve = (value: unknown): JsonObject => { const node = object(value); return typeof node['@id'] === 'string' ? { ...references.get(node['@id']), ...node } : node; };
  const fields: JobPageFields = { jobUrl };
  const job = jobs[0];
  if (job) {
    const company = jobPlainText(resolve(job.hiringOrganization).name, 200); if (company) fields.companyName = company;
    const role = jobPlainText(job.title, 300); if (role) fields.roleTitle = role;
    const description = jobPlainText(job.description, 20000); if (description) fields.jobDescription = description;
    const locations = array(job.jobLocation).map(value => {
      const place = resolve(value); const address = resolve(place.address);
      return [address.addressLocality, address.addressRegion, typeof address.addressCountry === 'object' ? resolve(address.addressCountry).name : address.addressCountry].map(value => jobPlainText(value)).filter(Boolean).join(', ') || jobPlainText(place.name);
    }).filter(Boolean);
    if (array(job.jobLocationType).includes('TELECOMMUTE')) locations.unshift('Remote');
    if (locations.length) fields.location = [...new Set(locations)].join(' / ').slice(0, 300);
    const salary = resolve(job.baseSalary); const amount = resolve(salary.value);
    const finite = (value: unknown): string => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? String(value) : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? value : '';
    const low = finite(amount.minValue); const high = finite(amount.maxValue);
    const value = finite(amount.value) || finite(salary.value) || finite(job.baseSalary) || (low && high ? `${low}–${high}` : low ? `From ${low}` : high ? `Up to ${high}` : '');
    if (value) fields.salaryRange = [jobPlainText(salary.currency, 20), value, jobPlainText(amount.unitText || salary.unitText, 30)].filter(Boolean).join(' ').slice(0, 200);
    if (typeof job.validThrough === 'string') { const date = job.validThrough.slice(0, 10); if (calendarDate.safeParse(date).success) fields.deadline = date; }
    const complete = Boolean(fields.companyName && fields.roleTitle);
    return { status: complete ? 'extracted' : 'partial', source: 'structured-data', fields, message: complete ? 'Job details found. Review them before saving.' : 'Some job details were found. Complete the missing fields before saving.' };
  }
  const head = document.replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  let title = '';
  for (const tag of head.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) { const attrs = attributes(tag[0]); if (attrs.property?.toLowerCase() === 'og:title') { title = jobPlainText(attrs.content, 300); break; } }
  title ||= jobPlainText(head.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1], 300);
  // Avoid filling the role with a login page or bot challenge title.
  if (title && !/\b(sign[ -]?in|log[ -]?in|access denied|just a moment|verify you|captcha|security check|page not found|forbidden)\b/i.test(title)) fields.roleTitle = title;
  return { status: 'partial', source: fields.roleTitle ? 'page-title' : 'link', fields, message: fields.roleTitle ? 'Only the page title was available. Check the role and add the missing details.' : 'No job details were available. Your link is kept; fill in the details below.' };
}
