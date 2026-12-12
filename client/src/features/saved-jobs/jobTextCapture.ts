import { safeSavedJobUrl } from './savedJobs.types.js';
import type { JobFieldSuggestions } from './jobCapture.js';

export interface JobLinkProvider {
  id: 'workday' | 'greenhouse' | 'lever' | 'linkedin' | 'indeed';
  name: string;
}

/** Detection describes the pasted link; it does not imply a supported API or contact the site. */
export function detectJobProvider(value: string): JobLinkProvider | null {
  const safe = value.length <= 2048 ? safeSavedJobUrl(value.trim()) : null;
  if (!safe) return null;
  const host = new URL(safe).hostname.toLowerCase().replace(/\.$/, '');
  if (host.endsWith('.myworkdayjobs.com')) return { id: 'workday', name: 'Workday' };
  if (host.endsWith('.greenhouse.io')) return { id: 'greenhouse', name: 'Greenhouse' };
  if (/^jobs(?:\.eu)?\.lever\.co$/.test(host)) return { id: 'lever', name: 'Lever' };
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) return { id: 'linkedin', name: 'LinkedIn' };
  if (host === 'indeed.com' || host.endsWith('.indeed.com')) return { id: 'indeed', name: 'Indeed' };
  return null;
}

export interface JobTextPreview { fields: JobFieldSuggestions; message: string }
const fieldLabels = {
  companyName: 'company(?: name)?|employer|hiring (?:company|organi[sz]ation)',
  roleTitle: 'job title|position title|role title|title|role|position',
  location: '(?:(?:job|work|primary|office) )?locations?|workplace',
  salaryRange: '(?:base )?salary(?: range)?|compensation(?: range)?|pay(?: range)?',
  deadline: '(?:application )?deadline|closing date|apply by'
};
const anyLabel = new RegExp(`^(?:${Object.values(fieldLabels).join('|')})\\s*[:：]?\\s*$`, 'i');
const inlineLabel = new RegExp(`^(?:${Object.values(fieldLabels).join('|')})\\s*[:：]`, 'i');
const section = /^(?:job description|description|about (?:us|the (?:job|role|company))|responsibilities|requirements|qualifications|what (?:you|we).*)\s*[:：]?$/i;
const roleWords = /\b(engineer|developer|designer|analyst|scientist|manager|management|intern|consultant|specialist|director|recruiter|coordinator|architect|accountant|nurse|technician|associate|administrator|researcher|lead|representative|assistant|officer|operator)\b/i;
const interfaceLine = /^(?:apply(?: now)?|save(?: job)?|share|back(?: to jobs)?|job details|careers|menu|home|full[ -]time|part[ -]time|posted .+|time type|job requisition id)$/i;
const cleanLine = (value: string) => value.replace(/^\s*[-*•]\s+/, '').replace(/[\t ]+/g, ' ').trim();

function labeledValues(lines: string[], labels: string, maximum: number): string[] {
  const inline = new RegExp(`^(?:${labels})\\s*[:：]\\s*(\\S.*)$`, 'i');
  const heading = new RegExp(`^(?:${labels})\\s*[:：]?\\s*$`, 'i');
  const values: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const value = inline.exec(lines[index])?.[1] || (heading.test(lines[index]) ? lines[index + 1] : '');
    if (!value || anyLabel.test(value) || inlineLabel.test(value) || section.test(value) || interfaceLine.test(value) || /^https?:\/\//i.test(value)) continue;
    const clean = cleanLine(value);
    if (clean && clean.length <= maximum) values.push(clean);
  }
  return [...new Set(values)];
}

function calendarDate(value: string): string | undefined {
  const date = value.match(/^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/u)?.[1];
  if (!date) return undefined;
  const parsed = new Date(date + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : undefined;
}

/** Conservative, bounded text extraction in the browser. Uncertain details stay blank for review. */
export function parsePastedJobText(raw: string): JobTextPreview {
  const text = raw.slice(0, 20000).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!text) return { fields: {}, message: 'Paste the job posting text first.' };
  const fields: JobFieldSuggestions = { jobDescription: text };
  const lines = text.split('\n').map(cleanLine).filter(Boolean).slice(0, 1000);
  const companies = labeledValues(lines, fieldLabels.companyName, 200);
  const roles = labeledValues(lines, fieldLabels.roleTitle, 300);
  if (companies.length > 1 || roles.length > 1) {
    return { fields, message: 'The text may contain several jobs. It was kept as the description; enter the company and role for the job you want to save.' };
  }
  if (companies.length === 1) fields.companyName = companies[0];
  if (roles.length === 1) fields.roleTitle = roles[0];

  // An explicit job heading can supply a title and employer without guessing from body prose.
  for (const [index, line] of lines.slice(0, 8).entries()) {
    if (section.test(line)) break;
    if (index > 0 && anyLabel.test(lines[index - 1])) continue;
    if (interfaceLine.test(line) || anyLabel.test(line) || line.includes(':') || line.length > 180 || line.split(' ').length > 20
      || /^(?:we|our|you|your|this|the|about|what|who|join|help|support|looking|seeking|hiring|apply|welcome|responsible|requirements|must)\b/i.test(line)
      || /^(?:lead|manage|build|develop|design|coordinate|collaborate|work|drive|ensure|create)\s+(?:a|an|the|our|with|to|on|in)\b/i.test(line)
      || /[.!?]$/.test(line)) continue;
    const at = line.match(/^(.+?)\s+(?:at|@)\s+(.+)$/i);
    const hiring = line.match(/^(.+?)\s+(?:is\s+)?hiring\s+(.+)$/i);
    const role = at?.[1] || hiring?.[2] || line;
    const company = at?.[2] || hiring?.[1];
    if (!roleWords.test(role)) continue;
    fields.roleTitle ||= role;
    if (company && company.length <= 200 && !/^(?:our|the|a|an)\b/i.test(company)) fields.companyName ||= company;
    break;
  }
  const locations = labeledValues(lines, fieldLabels.location, 300);
  if (locations.length) fields.location = locations.join(' / ').slice(0, 300);
  const salaries = labeledValues(lines, fieldLabels.salaryRange, 200).filter(value => /\d/.test(value));
  if (salaries.length === 1) fields.salaryRange = salaries[0];
  const deadlines = labeledValues(lines, fieldLabels.deadline, 100).map(calendarDate).filter((value): value is string => Boolean(value));
  if (new Set(deadlines).size === 1) fields.deadline = deadlines[0];
  const details = Object.keys(fields).length - 1;
  return { fields, message: details
    ? 'Suggestions from pasted text are ready. Review the form below before saving.'
    : 'The text was kept as the job description. Review the company, role and other details below before saving.' };
}
