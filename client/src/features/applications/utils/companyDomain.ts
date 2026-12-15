export interface JobDomainSuggestion {
  domain: string | null;
  detectedSource: 'LinkedIn' | 'Internshala' | 'Indeed / Naukri' | 'Careers Page' | 'Other';
}

function websiteUrl(value: string): URL | null {
  const input = value.trim();
  if (!input || /\s/.test(input)) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(input) ? input : `https://${input}`);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

/** Normalize a user-provided host without guessing a company or public suffix. */
export function normalizeCompanyDomain(value: string): string | null {
  const url = websiteUrl(value.trim().replace(/^@/, ''));
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  const labels = host.split('.');
  if (host.length > 253 || labels.length < 2 || labels.some(label => label.length > 63 || !/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(label))
    || labels[labels.length - 1].length < 2 || !/[a-z]/.test(labels[labels.length - 1])) return null;
  return host;
}

const hostedJobSites = ['myworkdayjobs.com', 'myworkday.com', 'workday.com', 'greenhouse.io', 'greenhouse.com', 'lever.co',
  'ashbyhq.com', 'smartrecruiters.com', 'workable.com', 'bamboohr.com', 'jobvite.com', 'icims.com', 'successfactors.com',
  'jobs2web.com', 'taleo.net', 'breezy.hr', 'rippling.com', 'applytojob.com', 'recruitee.com', 'wellfound.com', 'glassdoor.com', 'ziprecruiter.com'];
const sharedLinkSites = ['x.com', 'twitter.com', 't.co', 'facebook.com', 'instagram.com', 'wa.me', 'whatsapp.com', 'youtube.com',
  'youtu.be', 't.me', 'telegram.me', 'linktr.ee', 'bit.ly', 'tinyurl.com'];
const belongsTo = (host: string, domain: string) => host === domain || host.endsWith('.' + domain);

/** A website hostname is only a suggestion, never a verified employer domain. */
export function jobDomainSuggestion(value: string): JobDomainSuggestion | null {
  const host = normalizeCompanyDomain(value);
  if (!host) return null;
  if (['linkedin.com', 'lnkd.in'].some(domain => belongsTo(host, domain))) return { domain: null, detectedSource: 'LinkedIn' };
  if (belongsTo(host, 'internshala.com')) return { domain: null, detectedSource: 'Internshala' };
  if (['indeed.com', 'indeed.co.in', 'naukri.com'].some(domain => belongsTo(host, domain))) return { domain: null, detectedSource: 'Indeed / Naukri' };
  if (hostedJobSites.some(domain => belongsTo(host, domain))) return { domain: null, detectedSource: 'Careers Page' };
  if (sharedLinkSites.some(domain => belongsTo(host, domain))) return { domain: null, detectedSource: 'Other' };
  return { domain: host, detectedSource: 'Careers Page' };
}
