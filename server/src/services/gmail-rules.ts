import { createHash } from 'node:crypto';
import { ApplicationStatus } from '@applytrack/database';

export function gmailEventId(userId: string, messageId: string): string {
  const hash = createHash('sha256').update(`gmail-event:${userId}:${messageId}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
export function emailAddress(header: string): string {
  return (header.match(/<?([A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+)>?/i)?.[1] || '').toLowerCase();
}
export function applicationAcknowledgement(subject: string, snippet: string): boolean {
  return /(?:thank(?:s| you) for (?:your )?apply(?:ing)?|thank you for your application|application (?:received|submitted|confirmation)|received your application|application was sent|you applied to|applied successfully)/i.test(`${subject} ${snippet}`);
}
export function transactionalEmail(from: string, subject: string): boolean {
  return /\b(?:verification code|security alert|password reset|reset (?:your )?password|one.time (?:code|password)|otp|new sign.in|new device|payment receipt|order confirmed|bank statement|newsletter|weekly digest)\b/i.test(subject)
    || /(?:accounts\.google\.com|noreply@github\.com|notifications@github\.com|security@|billing@|auth@)/i.test(from);
}
export function emailStage(subject: string, snippet: string): ApplicationStatus | null {
  const text = `${subject} ${snippet}`;
  if (/\b(?:offer letter|job offer|offer of employment|formal (?:job |employment )?offer|pleased to offer you (?:the |a |an )?(?:position|role|employment))\b/i.test(text)) return ApplicationStatus.OFFER;
  if (/\b(?:not (?:be )?(?:moving|proceeding) forward|will not be proceeding with your application|pursu(?:e|ing) other (?:candidates|applicants)|regret to inform|position has been filled|application (?:was |has been )?(?:rejected|unsuccessful)|decided to move forward with other)\b/i.test(text)) return ApplicationStatus.REJECTED;
  if (/\b(?:online assessment|assessment invitation|complete (?:the |your )?assessment|coding (?:test|challenge)|technical assessment|take.home|hackerrank|codility|codesignal|test link|online test|screening test|hiring challenge)\b/i.test(text)) return ApplicationStatus.OA_TEST;
  if (/\b(?:interview|technical round|coding round|managerial round|discussion round|schedule a (?:call|chat)|phone screen|face.to.face)\b/i.test(text)) return ApplicationStatus.INTERVIEW;
  return null;
}
export function recruitmentMessage(subject: string, snippet: string): boolean {
  return /\b(?:application|recruit(?:er|ing|ment)?|hiring|candidate|availability|next steps|interview|assessment|resume|portfolio)\b/i.test(`${subject} ${snippet}`);
}
export function roleMentioned(role: string, text: string): boolean {
  const clean = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const name = clean(role);
  return name.length >= 5 && !['role not specified', 'role via linkedin', 'application via cold email'].includes(name) && (` ${clean(text)} `).includes(` ${name} `);
}
