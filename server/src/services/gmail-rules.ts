import { createHash } from 'node:crypto';
import { ApplicationStatus } from '@applytrack/database';
import { roleIdentity } from './application-identity.js';

export const GMAIL_STAGE_RULES_VERSION = '2026-12-17-readonly-content-1';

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
function conditionalMay(text: string): boolean {
  // "may receive" is tentative; a date such as "May 4" is not.
  return /\bmay\s+(?:receive|be|get|have|offer|extend|issue|send|prepare|proceed|progress|move|advance|schedule|result|lead|consider|decide|make)\b/i.test(text);
}
/** Explicit next-stage decisions can name just "assessment", without an
 * invitation, link or task instruction. Conditional process descriptions do
 * not establish that the recipient has actually advanced. */
function assessmentAdvancement(text: string): boolean {
  const progression = /\b(?:(?:mov(?:e|ing|ed)|proceed(?:ing|ed)?|progress(?:ing|ed)?|advanc(?:e|ing|ed))(?:\s+(?:you|your (?:application|candidacy)))?(?:\s+(?:forward|ahead))?\s+(?:to|for|with|into)\s+(?:(?:the|an?|our|your|next)\s+)?(?:(?:online|technical|coding|skills?)\s+)?assessment|(?:selected|shortlisted|invited)(?:\s+you)?\s+(?:for|to)\s+(?:(?:the|an?|our|your|next)\s+)?assessment)\b/i;
  return text.split(/[.!?\n]+/).some(sentence => {
    if (!/\b(?:we|i|you|your|please)\b/i.test(sentence) || !progression.test(sentence)) return false;
    if (/\b(?:if|unless|once|when|should|assuming|only (?:the )?(?:shortlisted|selected|successful)|might|could|can|not|never|cannot|can['’]t|won['’]t|(?:isn|aren|wasn|weren|don|doesn|didn|haven|hasn|hadn|wouldn|couldn|mustn)['’]t|unable|pending|possible|potential|considering|whether)\b/i.test(sentence) || conditionalMay(sentence)) return false;
    return !/\bwould\b/i.test(sentence) || /\b(?:we|i)\s+would\s+like\s+to\b/i.test(sentence);
  });
}
export function currentReplySnippet(snippet: string): string {
  return snippet.split(/(?:\r?\n\s*(?:>|&gt;)|\bOn\s+(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?|\d{1,2})(?:\s|,)[\s\S]{0,300}?\bwrote:|[-–—]{2,}\s*Original Message\s*[-–—]{2,})/i)[0];
}
/** A new interview invitation outranks mentions of an earlier assessment.
 * Recognisable reply-history separators keep old invitations out of this
 * higher-confidence path; reply text is processed transiently without body storage. */
function interviewAdvancement(subject: string, snippet: string): boolean {
  const currentSnippet = currentReplySnippet(snippet);
  const text = `${subject} ${currentSnippet}`;
  const currentInstructions = currentSnippet.trim() || subject;
  // An instruction to take the assessment remains the current task, even if
  // the message also describes interviews later in the hiring process.
  if (/\b(?:complete|take|submit)\s+(?:(?:the|your|an?|our)\s+)?(?:(?:online|coding|technical|skills?)\s+)?assessment\b/i.test(currentInstructions)) return false;
  if (assessmentAdvancement(currentInstructions) && !/\b(?:completed|passed|finished|submitted)\b.{0,60}\bassessment\b/i.test(currentInstructions)) return false;
  const invitation = /\b(?:interview invitation|invitation (?:to|for) (?:an? |your )?interview|(?:invite you|invited) (?:to|for) (?:an? |your |the )?interview|(?:schedule|reschedule)(?:d|ing)? (?:your |an? |the )?interview|(?:your |the )?interview (?:is |has been )?(?:scheduled|confirmed))\b/i;
  return text.split(/[.!?\n]+/).some(sentence => {
    if (!invitation.test(sentence)) return false;
    if (/\b(?:if|unless|once|when|only (?:the )?(?:shortlisted|selected|successful)|might|could|not|never|cannot|can['’]t|won['’]t|(?:isn|aren|wasn|weren|don|doesn|didn|haven|hasn|hadn|wouldn|couldn|mustn)['’]t|unable|pending|possible|potential)\b/i.test(sentence) || conditionalMay(sentence)) return false;
    return !/\bwould\b/i.test(sentence) || /\bwould\s+like\s+to\b/i.test(sentence);
  });
}
function uncertainDecision(text: string): boolean {
  return /\b(?:if|unless|might|could|pending|awaiting|potential|possible|not yet|not currently)\b/i.test(text)
    || conditionalMay(text)
    || /\b(?:after|once|when|until)\s+(?:(?:final|internal|hr|management)\s+)?(?:approval|approved)\b/i.test(text)
    || /\b(?:will|would)\s+(?:be\s+)?(?:prepared|prepare|sent|send|received|receive|issued|issue|shared|share)\b/i.test(text);
}
/** Classify actual employer decisions, not references to a possible offer.
 * Current reply text is authoritative over a reused subject or quoted history. */
function finalHiringDecision(subject: string, snippet: string): ApplicationStatus | null {
  const offerNoun = /\b(?:offer letter|job offer|offer of employment|formal (?:job |employment )?offer)\b/i;
  const rejection = /\b(?:not (?:be )?(?:moving|proceeding) forward|unable to (?:move|proceed|go) forward with your (?:application|candidacy)|will not be proceeding with your application|not to (?:progress|proceed) with your application|not be taking your application further|pursu(?:e|ing) other (?:candidates|applicants)|regret to inform|position has been filled|application (?:was |has been )?(?:rejected|unsuccessful)|decided to move forward with other|(?:unable to|cannot|can['’]t|will not|won['’]t)\s+(?:(?:extend|make|provide|issue)\s+(?:you\s+)?(?:(?:a|an|the|any)\s+)?(?:job\s+)?offer|offer\s+you\s+(?:(?:a|an|the)\s+)?(?:(?:[\p{L}\p{N}'’+&/-]+)\s+){0,10}(?:position|role|employment|internship|job)))\b/iu;
  const directOffer = /\b(?:(?:pleased|happy|delighted|excited|would like|want) to offer|we (?:are offering|offer|have offered|like(?: to)? offer))\s+you\s+(?:(?:the|a|an)\s+)?(?:[\p{L}\p{N}'’+&/-]+\s+){0,10}(?:position|role|employment|internship|job)\b/iu;
  const sentences = snippet.split(/[.!?\n]+/).filter(sentence => sentence.trim());
  const rejected = sentences.some(sentence => {
    const match = rejection.exec(sentence);
    if (!match || /\b(?:yet|pending|awaiting)\b/i.test(sentence) || /\bnot (?:be )?moving forward with other (?:candidates|applicants)\b/i.test(sentence)) return false;
    return !uncertainDecision(sentence.slice(0, match.index));
  });
  const offered = sentences.some(sentence => {
    if (uncertainDecision(sentence) || /\b(?:no|not|never|cannot|can['’]t|won['’]t|unable|(?:isn|aren|wasn|weren|don|doesn|didn|haven|hasn|wouldn|couldn)['’]t)\b/i.test(sentence)) return false;
    const direct = directOffer.exec(sentence);
    if (direct && !/\b(?:interview|assessment|test|course|training|bootcamp|webinar)\b/i.test(direct[0])) return true;
    return offerNoun.test(sentence) && /\b(?:attached|enclosed|issued|extended|available|ready|accept|review|sign|please find|here is|here['’]s)\b/i.test(sentence);
  });
  if (rejected && !offered) return ApplicationStatus.REJECTED;
  if (offered && !rejected) return ApplicationStatus.OFFER;
  if (rejected || offered) return null; // Leave conflicting current decisions unclassified.
  if (uncertainDecision(snippet) || /\b(?:not|no|never|cannot|unable)\b/i.test(snippet)) return null;
  // A fresh subject can carry the decision. Re:/Fwd: subjects may describe an
  // older decision, so their current text must establish it independently.
  if (/^(?:re|fw|fwd)\s*:/i.test(subject.trim()) || uncertainDecision(subject)) return null;
  if (rejection.test(subject)) return ApplicationStatus.REJECTED;
  if (offerNoun.test(subject) && !/\b(?:no|not|never|cannot|unable)\b/i.test(subject)) return ApplicationStatus.OFFER;
  return null;
}
export function emailStage(subject: string, snippet: string): ApplicationStatus | null {
  snippet = currentReplySnippet(snippet);
  const text = `${subject} ${snippet}`;
  if (nonRecruitmentContent(subject, snippet)) return null;
  const decision = finalHiringDecision(subject, snippet);
  if (decision) return decision;
  const assessmentAdvanced = assessmentAdvancement(text);
  const interviewAdvanced = interviewAdvancement(subject, snippet);
  if (applicationAcknowledgement(subject, snippet)) {
    const directInvitation = /\b(?:interview invitation|invitation (?:to|for) (?:an? |your )?interview|(?:schedule|reschedule|confirm)(?:d|ing)? (?:your |an? |the )?interview|your interview (?:is|has been)|assessment invitation|complete (?:the |your )?assessment|your (?:coding|online) test (?:link|is))\b/i;
    // Acknowledgements often describe a possible future hiring process.
    const actionable = text.split(/[.!?\n]+/).filter(sentence => !/\b(?:only (?:the )?(?:shortlisted|selected|successful) candidates|if you (?:are|have been)|if selected|if shortlisted|may be (?:contacted|invited)|should you be (?:selected|shortlisted))\b/i.test(sentence)).join('. ');
    if (!directInvitation.test(actionable) && !assessmentAdvanced && !interviewAdvanced) return null;
  }
  if (interviewAdvanced) return ApplicationStatus.INTERVIEW;
  if (assessmentAdvanced || /\b(?:online assessment|assessment invitation|complete (?:the |your )?assessment|coding (?:test|challenge)|technical assessment|take.home|hackerrank|codility|codesignal|test link|online test|screening test|hiring challenge)\b/i.test(text)) return ApplicationStatus.OA_TEST;
  if (/\b(?:interview|technical round|coding round|managerial round|discussion round|schedule a (?:call|chat)|phone screen|face.to.face)\b/i.test(text)) return ApplicationStatus.INTERVIEW;
  return null;
}
export function nonRecruitmentContent(subject: string, snippet: string): boolean {
  const text = `${subject} ${snippet}`;
  const promotion = /\b(?:weekly contest|biweekly contest|monthly contest|programming contest|coding contest|contest (?:reminder|starts|registration|results)|weekly (?:coding )?challenge|leaderboard|masterclass|webinar|bootcamp|interview prep(?:aration)?|interview practice|certification (?:test|exam)|scholarship test|(?:enroll|enrol|register|discount|sale|free).{0,40}(?:course|training|class))\b/i.test(text);
  const hiringContext = /\b(?:your candidacy|your (?:job |employment )?application (?:for|to|with)|(?:application|applied) for .{0,100}(?:position|role)|(?:position|role) (?:at|with) |recruitment process|hiring process|hiring (?:contest|challenge|competition))\b/i.test(text);
  const namedRole = explicitApplicationRole(subject, snippet) || '';
  const specificApplication = /\b(?:engineer|developer|designer|analyst|manager|intern|scientist|consultant|specialist|architect|researcher|officer|sde|sre|qa)\b/i.test(namedRole)
    && /\b(?:application|applied|applying|candidacy|recruitment|hiring)\b/i.test(text);
  return promotion && !hiringContext && !specificApplication;
}
export function recruitmentMessage(subject: string, snippet: string): boolean {
  return /\b(?:application|recruit(?:er|ing|ment)?|hiring|candidate|availability|next steps|interview|assessment|resume|portfolio)\b/i.test(`${subject} ${snippet}`);
}
export function roleMentioned(role: string, text: string): boolean {
  const clean = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const name = clean(role);
  return name.length >= 5 && !['role not specified', 'role via linkedin', 'application via cold email'].includes(name) && (` ${clean(text)} `).includes(` ${name} `);
}

export function explicitApplicationRole(subject: string, snippet: string): string | null {
  const patterns = [
    /\b(?:application for|applied for|position of|role of|position:|role:)\s+(.+?)(?=\s+at\b|\s+(?:position|role)\b|[.!?\n]|$)/i,
    /\b(?:for the|for our)\s+(.+?)\s+(?:position|role)\b/i
  ];
  for (const text of [subject, snippet]) {
    for (const pattern of patterns) { const value = text.match(pattern)?.[1]?.trim(); if (value) return value; }
  }
  const named = subject.replace(/^(?:(?:re|fw|fwd):\s*)+/i, '').match(/^(.+?)\s+(?:application|interview|assessment)\b/i)?.[1]?.trim();
  if (!named || /^(?:please|complete|take|schedule|reschedule|confirm|invitation|we|congratulations|action required|reminder)\b/i.test(named)) return null;
  // A bare company or assessment instruction is not an explicit job title.
  return /\b(?:engineer|developer|designer|analyst|manager|intern|internship|scientist|consultant|associate|specialist|architect|researcher|officer|recruiter|sde|sre|qa)\b/i.test(named) ? named : null;
}

export function roleConflictsWithEmail(role: string, company: string, explicitRole: string | null): boolean {
  if (!explicitRole) return false;
  const clean = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const known = roleIdentity(role, company);
  let named = clean(explicitRole).replace(/^(?:your|the|our)\s+/, '');
  const firm = clean(company);
  if (firm && named.startsWith(firm + ' ')) named = named.slice(firm.length + 1);
  named = roleIdentity(named, company);
  if (named === firm || /^(?:your|the|our|job|internship|career|application)$/.test(named)) return false;
  if (!named || !known || ['role not specified', 'role via linkedin', 'application via cold email'].includes(known)) return false;
  return !(` ${known} `).includes(` ${named} `) && !(` ${named} `).includes(` ${known} `);
}
