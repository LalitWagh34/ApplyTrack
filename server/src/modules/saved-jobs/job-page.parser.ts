import { calendarDate } from './saved-jobs.schemas.js';

export interface JobPageFields { jobUrl: string; companyName?: string; roleTitle?: string; location?: string; salaryRange?: string; jobDescription?: string; deadline?: string }
export interface JobPagePreview { status: 'extracted' | 'partial' | 'unavailable'; source: 'structured-data' | 'platform-data' | 'page-content' | 'page-title' | 'link'; fields: JobPageFields; message: string }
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
  for (const match of tag.matchAll(/([^\s=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) result[match[1].toLowerCase()] = entities(match[2] ?? match[3] ?? match[4] ?? '');
  return result;
}

interface PageElement { tag: string; attrs: Record<string, string>; children: Array<PageElement | string>; parent?: PageElement }
const genericTitle = /\b(sign[ -]?in|log[ -]?in|access denied|just a moment|verify you|captcha|security check|page not found|forbidden|privacy policy|cookie policy|no longer available|position (?:has been )?filled|job (?:has )?expired)\b/i;
function usableRole(value: string): boolean {
  return value.length > 2 && value.length <= 180 && value.split(/\s+/).length <= 22 && !genericTitle.test(value)
    && !/^(?:(?:our|your|all|open|search|find|current|available|latest|explore)\s+)*(?:careers?|jobs?|opportunities|vacancies|job (?:details|search|openings|opportunities)|join (?:us|our team)|apply(?: now)?|application form|home|welcome|about us|contact us)(?:\s+(?:at|with|in|for)\b.*)?(?:\s*[|–—-].*)?[.!]?$/i.test(value);
}
const hiddenElement = (node: PageElement): boolean => ['script', 'style', 'template', 'noscript', 'nav', 'footer', 'aside', 'form', 'svg'].includes(node.tag)
  || 'hidden' in node.attrs || 'inert' in node.attrs || node.attrs['aria-hidden'] === 'true'
  || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(node.attrs.style || '')
  || /^(?:navigation|banner|contentinfo)$/.test(node.attrs.role || '')
  || /(?:^|[\s_-])(?:cookie|cookies|related-jobs|recommended-jobs)(?:$|[\s_-])/i.test(`${node.attrs.id || ''} ${node.attrs.class || ''}`);

/** A bounded text tree, never a browser DOM. Hidden/navigation content cannot
 * become field suggestions; no scripts, styles or remote resources are run. */
function pageElements(html: string): { root: PageElement; nodes: PageElement[] } {
  const root: PageElement = { tag: 'root', attrs: {}, children: [] }; const stack = [root]; const nodes: PageElement[] = [];
  const readable = html.replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  let tokens = 0;
  for (const token of readable.matchAll(/<\/?([a-z][\w:-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</gi)) {
    if (++tokens > 30000) break;
    if (!token[1]) { stack[stack.length - 1].children.push(token[3] || ''); continue; }
    const tag = token[1].toLowerCase();
    if (token[0].startsWith('</')) {
      let index = stack.length - 1;
      while (index > 0 && stack[index].tag !== tag) index--;
      if (index > 0) stack.length = index;
      continue;
    }
    if (stack.length >= 64) break;
    const parent = stack[stack.length - 1];
    const node: PageElement = { tag, attrs: attributes(token[2]), children: [], parent };
    parent.children.push(node); nodes.push(node);
    if (!/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag) && !/\/\s*$/.test(token[2])) stack.push(node);
  }
  return { root, nodes };
}
function pageText(node: PageElement): string {
  if (hiddenElement(node)) return '';
  const text = node.children.map(child => typeof child === 'string' ? child : pageText(child)).join('');
  return /^(?:div|p|section|article|main|h[1-6]|li|dt|dd|br|tr)$/.test(node.tag) ? `\n${text}\n` : text;
}
function descendant(node: PageElement, parent: PageElement): boolean {
  let current: PageElement | undefined = node;
  while (current) { if (current === parent) return true; current = current.parent; }
  return false;
}
function visibleElement(node: PageElement): boolean {
  let current: PageElement | undefined = node;
  while (current) { if (hiddenElement(current)) return false; current = current.parent; }
  return true;
}
function htmlJobFields(document: string): { fields: Omit<JobPageFields, 'jobUrl'>; source: JobPagePreview['source']; multiple: boolean; closed: boolean } {
  const { root, nodes } = pageElements(document);
  const visible = nodes.filter(visibleElement);
  const scope = visible.find(node => node.tag === 'main' || node.attrs.role === 'main') || visible.find(node => node.tag === 'article') || root;
  const scoped = visible.filter(node => descendant(node, scope));
  const cleanText = (node: PageElement, limit = 300) => jobPlainText(node.attrs.content || pageText(node), limit);
  const unique = (values: string[]): string => { const entries = [...new Set(values.filter(Boolean))]; return entries.length === 1 ? entries[0] : ''; };
  const meta = (names: string[], limit = 300): string => unique(visible.filter(node => node.tag === 'meta' && names.includes((node.attrs.property || node.attrs.name || '').toLowerCase())).map(node => cleanText(node, limit)));
  const property = (name: string, limit = 300): string => unique(scoped.filter(node => node.attrs.itemprop?.split(/\s+/).includes(name)).map(node => cleanText(node, limit)));
  const headings = [...new Set(scoped.filter(node => node.tag === 'h1').map(node => cleanText(node)).filter(usableRole))];
  const text = jobPlainText(pageText(scope), 40000);
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const labeled = (labels: string, limit: number): string => {
    const inline = new RegExp(`^(?:${labels})\\s*[:：]\\s*(.+)$`, 'i'); const heading = new RegExp(`^(?:${labels})\\s*[:：]?$`, 'i');
    const anotherField = /^(?:company(?: name)?|employer|hiring (?:company|organi[sz]ation)|job title|role title|position title|role|position|(?:(?:job|work|primary|office) )?locations?|workplace|(?:base )?salary(?: range)?|compensation(?: range)?|pay(?: range)?|(?:application )?deadline|closing date|apply by|job description|responsibilities|qualifications|requirements)\s*(?:[:：].*)?$/i;
    const values = lines.flatMap((line, index) => {
      const value = inline.exec(line)?.[1] || (heading.test(line) ? lines[index + 1] : '');
      return value && value.length <= limit && !anotherField.test(value) && !/^(?:apply(?: now)?|save job|share|https?:\/\/)/i.test(value) ? [value] : [];
    });
    return unique(values);
  };
  const fields: Omit<JobPageFields, 'jobUrl'> = {};
  const closed = scoped.some(node => /^(?:h[1-3]|p)$/.test(node.tag) && /^(?:(?:sorry[,!]?\s+)?(?:this|the)\s+)?(?:job|position|posting|vacancy)\s+(?:is no longer available|has (?:been (?:closed|filled)|expired)|is closed)\b/i.test(cleanText(node)));
  if (headings.length > 1 || closed) return { fields, source: 'link', multiple: headings.length > 1, closed };
  const title = meta(['og:title', 'twitter:title']) || unique(visible.filter(node => node.tag === 'title').map(node => cleanText(node)));
  let role = property('title') || meta(['job:title', 'job_title']) || headings[0] || labeled('job title|role title|position title|role|position', 180) || title;
  const at = role.match(/^(.+?)\s+(?:at|@)\s+([^|]+?)(?:\s*[|]\s*.*)?$/i);
  const company = property('hiringOrganization', 200) || meta(['job:company', 'hiringorganization'], 200) || labeled('company(?: name)?|employer|hiring (?:company|organi[sz]ation)', 200) || (at && usableRole(at[1]) ? at[2].trim() : '');
  if (at && company === at[2].trim()) role = at[1].trim();
  const site = meta(['og:site_name'], 200);
  role = role.replace(/\s+[|–—]\s+(.+)$/, (original, suffix: string) => suffix === company || suffix === site || /^(?:careers?|jobs?)(?:\b.*)?$/i.test(suffix) ? '' : original);
  if (usableRole(role)) fields.roleTitle = role;
  if (company && company !== role) fields.companyName = company;
  const location = property('jobLocation') || meta(['job:location']) || labeled('(?:(?:job|work|primary|office) )?locations?|workplace', 300);
  if (location) fields.location = location;
  const salary = property('baseSalary', 200) || meta(['job:salary'], 200) || labeled('(?:base )?salary(?: range)?|compensation(?: range)?|pay(?: range)?', 200);
  if (salary && /\d/.test(salary)) fields.salaryRange = salary;
  const deadline = property('validThrough', 100) || meta(['job:valid_through'], 100) || labeled('(?:application )?deadline|closing date|apply by', 100);
  if (/^\d{4}-\d{2}-\d{2}(?:$|[T\s])/.test(deadline) && calendarDate.safeParse(deadline.slice(0, 10)).success) fields.deadline = deadline.slice(0, 10);
  const descriptions = scoped.filter(node => node.attrs.itemprop?.split(/\s+/).includes('description') || `${node.attrs.id || ''} ${node.attrs.class || ''}`.split(/\s+/).some(value => /^(?:job[-_]?(?:description|details|content)|posting[-_]?description)$/.test(value.toLowerCase())));
  const descriptionNodes = new Set(descriptions);
  const outerDescriptions = descriptions.filter(node => {
    let parent = node.parent;
    while (parent) { if (descriptionNodes.has(parent)) return false; parent = parent.parent; }
    return true;
  });
  let description = unique(outerDescriptions.map(node => cleanText(node, 20000)));
  if (!description && fields.roleTitle) {
    const start = lines.findIndex(line => /^(?:job description|about (?:the |this )?(?:job|role|position)|responsibilities|what you(?:'ll| will) do)\s*[:：]?$/i.test(line));
    if (start >= 0) description = lines.slice(start).join('\n').slice(0, 20000);
    else {
      const candidate = meta(['description', 'og:description'], 20000);
      if (/\b(?:job|role|position|responsibilities|qualifications|hiring|join our team)\b/i.test(candidate)) description = candidate;
    }
  }
  if (description.length >= 40) fields.jobDescription = description;
  const contentFound = Boolean(headings.length || Object.keys(fields).some(key => key !== 'roleTitle'));
  return { fields, source: contentFound ? 'page-content' : fields.roleTitle ? 'page-title' : 'link', multiple: false, closed: false };
}
export function previewResult(fields: JobPageFields, source: JobPagePreview['source']): JobPagePreview {
  const count = Object.entries(fields).filter(([key, value]) => key !== 'jobUrl' && Boolean(value)).length;
  const coreFound = Boolean(fields.companyName && fields.roleTitle && fields.jobDescription);
  return { fields, source, status: coreFound ? 'extracted' : count ? 'partial' : 'unavailable', message: count
    ? `${coreFound ? 'Job details found' : 'Some details found'} (${count}/6 fields). Review before saving; missing details stay blank.`
    : 'No job details found. Keep the link and paste the posting text or enter the details.' };
}
/** Prefer bounded JSON-LD, then readable HTML. Never execute page scripts or render remote HTML. */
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
    const role = jobPlainText(job.title, 300); if (role && !genericTitle.test(role)) fields.roleTitle = role;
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
    if (typeof job.validThrough === 'string' && /^\d{4}-\d{2}-\d{2}(?:$|[T\s])/.test(job.validThrough)) { const date = job.validThrough.slice(0, 10); if (calendarDate.safeParse(date).success) fields.deadline = date; }
    const content = htmlJobFields(document);
    if (content.closed) return { status: 'unavailable', source: 'link', fields: { jobUrl }, message: 'This posting appears closed. Check the original page before saving.' };
    const same = (left: string | undefined, right: string | undefined) => !left || !right || left.toLowerCase().replace(/\W+/g, ' ').trim() === right.toLowerCase().replace(/\W+/g, ' ').trim();
    if (!content.closed && !content.multiple && same(fields.roleTitle, content.fields.roleTitle) && same(fields.companyName, content.fields.companyName)) {
      for (const key of ['companyName', 'roleTitle', 'location', 'salaryRange', 'deadline', 'jobDescription'] as const) if (!fields[key] && content.fields[key]) fields[key] = content.fields[key];
    }
    return previewResult(fields, 'structured-data');
  }
  const head = document.replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const content = htmlJobFields(head);
  if (content.closed || content.multiple) return { status: content.closed ? 'unavailable' : 'partial', source: 'link', fields, message: content.closed
    ? 'This posting appears closed. Check the original page before saving.'
    : 'This page may contain several jobs. Use an individual posting link or paste its details.' };
  return previewResult({ ...fields, ...content.fields }, content.source);
}
