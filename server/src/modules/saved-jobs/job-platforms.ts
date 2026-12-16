import { jobPlainText, previewResult, type JobPageFields, type JobPagePreview } from './job-page.parser.js';
import { calendarDate } from './saved-jobs.schemas.js';
import { validateJobPageUrl } from './job-page.transport.js';

export interface JobPlatformRequest {
  provider: 'greenhouse' | 'lever' | 'workday';
  endpoint: string;
  jobId: string;
}
const slug = /^[a-z\d_-]{1,100}$/i;
const postingId = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

/** Only explicit individual-posting URLs generate API requests. User-controlled
 * hosts, API URLs, board listings and arbitrary query URLs are never followed. */
export function jobPlatformRequest(raw: string): JobPlatformRequest | null {
  let url: URL; let parts: string[];
  try {
    url = validateJobPageUrl(raw);
    parts = url.pathname.split('/').filter(Boolean).map(part => decodeURIComponent(part));
    if (parts.some(part => /[/\\\u0000-\u001f]/.test(part) || part === '.' || part === '..')) return null;
  } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(host)) {
    const embedded = parts.length === 2 && parts[0] === 'embed' && parts[1] === 'job_app';
    const board = embedded ? url.searchParams.get('for') || '' : parts[0] || '';
    const id = embedded ? url.searchParams.get('token') || '' : parts.length === 3 && parts[1] === 'jobs' ? parts[2] : '';
    if (slug.test(board) && /^\d{1,20}$/.test(id)) return { provider: 'greenhouse', jobId: id, endpoint: `https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${id}?pay_transparency=true` };
  }
  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
    if ((parts.length === 2 || parts.length === 3 && parts[2] === 'apply') && slug.test(parts[0]) && postingId.test(parts[1])) {
      return { provider: 'lever', jobId: parts[1], endpoint: `https://${host === 'jobs.eu.lever.co' ? 'api.eu.lever.co' : 'api.lever.co'}/v0/postings/${parts[0]}/${parts[1]}` };
    }
  }
  const tenant = host.match(/^([a-z\d][a-z\d-]{0,62})\.wd\d+\.myworkdayjobs\.com$/)?.[1];
  const jobIndex = parts.indexOf('job');
  if (tenant && (jobIndex === 1 || jobIndex === 2 && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(parts[0])) && slug.test(parts[jobIndex - 1]) && parts.length > jobIndex + 1) {
    const id = parts[parts.length - 1].match(/_([a-z\d-]{1,100})$/i)?.[1];
    if (id) return { provider: 'workday', jobId: id, endpoint: `https://${host}/wday/cxs/${tenant}/${parts[jobIndex - 1]}/job/${parts.slice(jobIndex + 1).map(encodeURIComponent).join('/')}` };
  }
  return null;
}

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const values = (value: unknown): unknown[] => Array.isArray(value) ? value.slice(0, 50) : [];
const text = (value: unknown, max = 300): string => typeof value === 'string' ? jobPlainText(value, max) : '';
function description(value: unknown): string {
  // Public APIs can return HTML, escaped HTML, or twice-escaped HTML.
  let result = text(value, 40000);
  for (let i = 0; i < 2 && /(?:&(?:amp;)?(?:lt|gt);|<\/?[a-z])/i.test(result); i++) result = jobPlainText(result, 40000);
  return result.slice(0, 20000);
}
function deadline(value: unknown): string {
  const candidate = text(value, 100);
  return /^\d{4}-\d{2}-\d{2}(?:$|[T\s])/.test(candidate) && calendarDate.safeParse(candidate.slice(0, 10)).success ? candidate.slice(0, 10) : '';
}
function salary(low: unknown, high: unknown, currency: unknown, unit?: unknown): string {
  const amount = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e12 ? value : undefined;
  const minimum = amount(low); const maximum = amount(high);
  if (minimum === undefined && maximum === undefined || minimum !== undefined && maximum !== undefined && minimum > maximum) return '';
  const range = minimum !== undefined && maximum !== undefined ? `${minimum}–${maximum}` : minimum !== undefined ? `From ${minimum}` : `Up to ${maximum}`;
  return [text(currency, 20), range, text(unit, 30)].filter(Boolean).join(' ');
}

export function parsePlatformJob(request: JobPlatformRequest, payload: unknown, jobUrl: string): JobPagePreview | null {
  const data = object(payload); const fields: JobPageFields = { jobUrl };
  if (request.provider === 'greenhouse') {
    if (String(data.id) !== request.jobId || typeof data.title !== 'string') return null;
    fields.roleTitle = text(data.title); fields.companyName = text(data.company_name, 200);
    fields.location = text(object(data.location).name); fields.jobDescription = description(data.content);
    fields.deadline = deadline(data.application_deadline);
    fields.salaryRange = values(data.pay_input_ranges).map(item => {
      const range = object(item);
      const cents = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value / 100 : undefined;
      const formatted = salary(cents(range.min_cents), cents(range.max_cents), range.currency_type);
      return formatted ? [text(range.title, 70), formatted].filter(Boolean).join(': ') : '';
    }).filter(Boolean).join('; ').slice(0, 200);
  } else if (request.provider === 'lever') {
    if (typeof data.id !== 'string' || data.id.toLowerCase() !== request.jobId.toLowerCase() || typeof data.text !== 'string') return null;
    fields.roleTitle = text(data.text);
    const categories = object(data.categories);
    const locations = [text(categories.location), ...values(categories.allLocations).map(value => text(value))].filter(Boolean);
    if (data.workplaceType === 'remote') locations.unshift('Remote');
    fields.location = [...new Set(locations)].join(' / ').slice(0, 300);
    const sections = [description(data.description || data.descriptionPlain)];
    for (const item of values(data.lists)) { const list = object(item); sections.push([text(list.text), description(list.content)].filter(Boolean).join('\n')); }
    sections.push(description(data.additional || data.additionalPlain));
    fields.jobDescription = sections.filter(Boolean).join('\n\n').slice(0, 20000);
    const range = object(data.salaryRange);
    fields.salaryRange = salary(range.min, range.max, range.currency, range.interval);
    // Lever's published response has no employer-name or closing-date field.
    // Do not manufacture either from the board slug, text or creation date.
  } else {
    return null;
  }
  for (const key of ['companyName', 'roleTitle', 'location', 'salaryRange', 'deadline', 'jobDescription'] as const) if (!fields[key]) delete fields[key];
  if (!fields.roleTitle) return null;
  return previewResult(fields, 'platform-data');
}

/** Fill API gaps only when the HTML describes the same role and employer. */
export function mergePlatformPreview(platform: JobPagePreview, html: JobPagePreview): JobPagePreview {
  if (html.status === 'unavailable' && /posting appears closed/.test(html.message)) return html;
  const same = (left?: string, right?: string) => !left || !right || left.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() === right.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!html.fields.roleTitle || !same(platform.fields.roleTitle, html.fields.roleTitle) || !same(platform.fields.companyName, html.fields.companyName)) return platform;
  const fields = { ...platform.fields };
  for (const key of ['companyName', 'roleTitle', 'location', 'salaryRange', 'deadline', 'jobDescription'] as const) if (!fields[key] && html.fields[key]) fields[key] = html.fields[key];
  return previewResult(fields, 'platform-data');
}
