export interface DismissedGmailApplication {
  companyName: string;
  companyDomain: string | null;
  roleTitle: string;
  updatedAt: Date;
}

export interface GmailApplicationIdentity {
  companyName: string;
  companyDomain: string | null;
  roleTitle: string;
  date: Date;
  text: string;
}

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function company(value: string): string {
  return normalize(value).replace(/(?:\s+(?:inc|incorporated|llc|ltd|limited|pvt|private))+$/, '');
}

function role(value: string, companyName: string): string {
  if (unknownRole(normalize(value))) return normalize(value);
  let result = normalize(value).replace(/^(?:(?:re|fw|fwd)\s+)+/, '')
    .replace(/^(?:job application|application|applying|resume|cv)(?:\s+(?:for|as|the|position of|role of))?\s+/, '');
  const suffix = ` at ${normalize(companyName)}`;
  if (result.endsWith(suffix)) result = result.slice(0, -suffix.length).trim();
  return result;
}

function unknownRole(value: string): boolean {
  return !value || ['role not specified', 'role via linkedin', 'application via cold email'].includes(value);
}

/** Archive time is the cutoff: replayed mail stays dismissed; later applications remain eligible. */
export function wasGmailApplicationDismissed(candidate: GmailApplicationIdentity, dismissed: DismissedGmailApplication): boolean {
  if (!Number.isFinite(candidate.date.getTime()) || !Number.isFinite(dismissed.updatedAt.getTime())
    || candidate.date > dismissed.updatedAt) return false;
  const sameCompany = Boolean(company(candidate.companyName) && company(candidate.companyName) === company(dismissed.companyName))
    || Boolean(candidate.companyDomain && dismissed.companyDomain
      && candidate.companyDomain.toLowerCase() === dismissed.companyDomain.toLowerCase());
  if (!sameCompany) return false;
  const candidateRole = role(candidate.roleTitle, candidate.companyName);
  const dismissedRole = role(dismissed.roleTitle, dismissed.companyName);
  if (unknownRole(candidateRole) || unknownRole(dismissedRole)) {
    // Never block a known different role just because both emails name the same company.
    if (unknownRole(candidateRole) && unknownRole(dismissedRole)) return true;
    return unknownRole(candidateRole) && (` ${normalize(candidate.text)} `).includes(` ${dismissedRole} `);
  }
  return candidateRole === dismissedRole;
}
