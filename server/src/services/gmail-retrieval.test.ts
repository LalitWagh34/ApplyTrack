import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import type { ExtractedEmailMetadata, PreparedApplication } from './gmail.service.js';
import { gmailEventId, emailStage, transactionalEmail, applicationAcknowledgement, nonRecruitmentContent } from './gmail-rules.js';
import { retrievalState, publicPreferences } from './gmail-retrieval-state.js';
import { gmailDeadline } from './gmail-deadline.js';
import { gmailThreadStore } from '../test-utils/gmail-thread-store.js';
import { gmailStageDiagnostic } from './gmail-diagnostics.js';
import { gmailMessageText, hasGmailReadAccess, MAX_GMAIL_TEXT } from './gmail-content.js';
import type { gmail_v1 } from 'googleapis';

test('stage diagnostics allow only decision fields and exclude private mail data', () => {
  const input = {
    previewLength: 0, detectedStage: null, confirmedStage: null,
    currentStage: 'INTERVIEW', resultingStage: 'INTERVIEW', outcome: 'no_stage_detected',
    subject: 'Private subject', snippet: 'Private body', from: 'private@example.test', messageId: 'private-id'
  } as const;
  assert.deepEqual(gmailStageDiagnostic(input), {
    event: 'gmail_stage_decision', rulesVersion: '2026-12-17-readonly-content-1',
    previewPresent: false, previewLength: 0, detectedStage: null, confirmedStage: null,
    currentStage: 'INTERVIEW', resultingStage: 'INTERVIEW', outcome: 'no_stage_detected'
  });
});

test('MIME extraction handles plain and HTML replies without attachments, quoted decisions or unbounded input', () => {
  const part = (mimeType: string, text: string): gmail_v1.Schema$MessagePart => ({ mimeType, body: { data: Buffer.from(text).toString('base64url') } });
  assert.equal(gmailMessageText({ mimeType: 'multipart/alternative', parts: [
    part('text/html', '<p>Old HTML</p>'), part('text/plain', 'We are pleased to offer you an internship.')
  ] }), 'We are pleased to offer you an internship.');
  const html = gmailMessageText(part('text/html', '<style>bad</style><p>Please complete your assessment.</p><div class="gmail_quote">Your job offer is attached.</div>'));
  assert.equal(emailStage('Re: Application', html), 'OA_TEST');
  assert.equal(html.includes('offer'), false); assert.equal(html.includes('bad'), false);
  assert.equal(gmailMessageText(part('text/html', '<p>We&#39;re pleased &amp; happy.</p>')), "We're pleased & happy.");
  assert.equal(gmailMessageText({ mimeType: 'multipart/mixed', parts: [
    { ...part('text/plain', 'Job offer'), filename: 'offer.txt' }, part('text/plain', 'Current reply')
  ] }), 'Current reply');
  assert.equal(gmailMessageText({ mimeType: 'text/plain', body: { attachmentId: 'not-downloaded' } }), '');
  assert.equal(gmailMessageText(part('text/plain', 'x'.repeat(30_000))).length, MAX_GMAIL_TEXT);
  assert.equal(gmailMessageText(part('text/plain', 'x'.repeat(300_000))), '');
  assert.equal(hasGmailReadAccess({ gmailReadAccessVersion: 1 }), true);
  assert.equal(hasGmailReadAccess({ gmailRetrieval: { classificationVersion: 3 } }), false);
  assert.equal(hasGmailReadAccess(null), false);
  assert.deepEqual(publicPreferences({ gmailReadAccessVersion: 1, gmailRetrieval: {}, targetRole: 'Intern' }), { targetRole: 'Intern' });
});

test('email deadlines retain explicit years and offsets and reject invalid or ambiguous clock times', () => {
  const received = new Date('2026-12-28T12:00:00Z');
  assert.equal(gmailDeadline('Within 48 hours', received)?.toISOString(), '2026-12-30T12:00:00.000Z');
  assert.equal(gmailDeadline('Scheduled for January 3, 2027 at 2:30 PM +05:30', received)?.toISOString(), '2027-01-03T09:00:00.000Z');
  assert.equal(gmailDeadline('Scheduled for 2027-01-03T14:30:00Z', received)?.toISOString(), '2027-01-03T14:30:00.000Z');
  assert.equal(gmailDeadline('Scheduled for January 3, 2027 at 2 PM UTC', received)?.toISOString(), '2027-01-03T14:00:00.000Z');
  assert.equal(gmailDeadline('Due by January 3', received)?.toISOString(), '2027-01-03T00:00:00.000Z');
  assert.equal(gmailDeadline('Due by 3 January 2027', received)?.toISOString(), '2027-01-03T00:00:00.000Z');
  for (const text of ['Due by February 30, 2027', 'Due by 2027-02-30', 'Scheduled for January 3, 2027 at 14:30',
    'Scheduled for January 3, 2027 at 14:30 IST', 'Scheduled for January 3, 2027 at 25:30 UTC',
    'Scheduled for January 3, 2027 at 2 PM PST', 'Due by 01/03/2027']) assert.equal(gmailDeadline(text, received), null, text);
});

test('Gmail rules distinguish recruitment from bank names, rescheduling and acknowledgements', () => {
  assert.equal(transactionalEmail('recruiter@bank.test', 'Bank interview invitation'), false);
  assert.equal(transactionalEmail('careers@google.com', 'Google application received'), false);
  assert.equal(transactionalEmail('billing@shop.test', 'Payment receipt'), true);
  assert.equal(emailStage('Unfortunately we must reschedule your interview', ''), 'INTERVIEW');
  assert.equal(emailStage('We are not moving forward with your application', ''), 'REJECTED');
  assert.equal(emailStage('Your application was received', ''), null);
  assert.equal(applicationAcknowledgement('Thank you for applying', ''), true);
  assert.equal(gmailEventId('a', 'm'), gmailEventId('a', 'm'));
  assert.notEqual(gmailEventId('a', 'm'), gmailEventId('b', 'm'));
  assert.deepEqual(publicPreferences({ targetRole: 'Engineer', gmailRetrieval: { cursor: 'private' } }), { targetRole: 'Engineer' });
  assert.equal(retrievalState({ gmailRetrieval: { cursor: 'broken' } }), null);
});

test('acknowledgements describing future interviews stay Applied; direct invitations and common rejection wording are recognised', () => {
  assert.equal(emailStage('Thank you for applying to Agoda', 'Your application for the Software Engineer Intern position has been received. Only shortlisted candidates will be contacted for an interview.'), null);
  assert.equal(emailStage('Application received', 'If you are selected, we will schedule your interview.'), null);
  assert.equal(emailStage('Application received', 'Please schedule your interview using the link.'), 'INTERVIEW');
  assert.equal(emailStage('Application received', 'Please complete your assessment.'), 'OA_TEST');
  assert.equal(emailStage('Your application outcome', 'We have decided not to progress with your application.'), 'REJECTED');
  assert.equal(emailStage('Your application outcome', 'We will not be taking your application further.'), 'REJECTED');
  assert.equal(emailStage('Regarding your Application to Agoda', 'It was great looking through your qualifications, however, we are sadly unable to move forward with your candidacy.'), 'REJECTED');
});

test('contests and interview courses are excluded while actual employer hiring messages remain eligible', () => {
  assert.equal(emailStage('LeetCode Weekly Contest - coding challenge starts soon', 'Join our weekly contest and improve your skills.'), null);
  assert.equal(emailStage('Free interview preparation masterclass', 'Register for our course and practice interview questions.'), null);
  assert.equal(nonRecruitmentContent('Coding Ninjas interview preparation course', 'Enroll in our bootcamp today.'), true);
  assert.equal(nonRecruitmentContent('Coding Ninjas application outcome', 'Your application for the Software Engineer position has been reviewed. We are unable to move forward with your candidacy. You may attend a free webinar.'), false);
  assert.equal(emailStage('Coding Ninjas application outcome', 'Your application for the Software Engineer position has been reviewed. We are unable to move forward with your candidacy.'), 'REJECTED');
  assert.equal(emailStage('Acme hiring challenge invitation', 'You are invited to complete your assessment as part of the hiring process.'), 'OA_TEST');
  assert.equal(nonRecruitmentContent('Application for Software Engineer', 'I completed a bootcamp and would like to join your team.'), false);
});

test('explicit assessment advancement is recognised without requiring an invitation or test link', () => {
  const subject = 'Re: Application for Intern: Lalit wagh';
  for (const snippet of [
    'Like your profile we are moving forward for the assessment lhase',
    'We like your profile. We are moving forward to the assessment phase.',
    'We are moving your application forward to the assessment round.',
    'We are moving forward for the assessment phase on May 4.',
    'We would like to proceed to the assessment.',
    'Please proceed with your assessment.',
    'We have shortlisted you for the assessment round.'
  ]) assert.equal(emailStage(subject, snippet), 'OA_TEST', snippet);
  assert.equal(emailStage('Application received', 'Thank you for your application. We are moving forward for the assessment phase.'), 'OA_TEST');
  for (const snippet of [
    'We like your profile and are moving forward.',
    'If selected, we will move forward for the assessment phase.',
    'Only shortlisted candidates will proceed to the assessment phase.',
    'We may move forward for the assessment.',
    'We have not yet decided to proceed to the assessment.',
    "We aren't moving forward for the assessment.",
    'When you are shortlisted, we will move forward for the assessment.',
    'Should we proceed to the assessment?',
    'We would proceed to the assessment if you are selected.'
  ]) assert.equal(emailStage(subject, snippet), null, snippet);
  assert.equal(emailStage(subject, 'We are not moving forward for the assessment phase.'), 'REJECTED');
});

test('interview scheduling takes precedence over a completed or quoted assessment', () => {
  const subject = 'Re: Application for Intern: Lalit wagh';
  for (const snippet of [
    'like to schedule interview for monday',
    'You have successfully completed the assessment. We would like to schedule your interview for Monday.',
    'You have successfully completed the online assessment. We would like to schedule your interview for Monday.',
    'You have successfully completed the online assessment. We would like to schedule your interview for May 4.',
    'like to schedule interview for monday. On Thursday the recruiter wrote: Like your profile we are moving forward for the assessment lhase'
  ]) assert.equal(emailStage(subject, snippet), 'INTERVIEW', snippet);
  assert.equal(emailStage('Re: Online assessment invitation', 'We would like to schedule your interview for Monday.'), 'INTERVIEW');
  assert.equal(emailStage('Re: Complete your online assessment', 'We would like to schedule your interview for Monday.'), 'INTERVIEW');
  assert.equal(emailStage(subject, 'Please complete your online assessment. If you pass, we will schedule your interview.'), 'OA_TEST');
  assert.equal(emailStage(subject, 'Please complete your assessment before we schedule your interview.'), 'OA_TEST');
  assert.equal(emailStage(subject, 'We are moving forward for the assessment. We will schedule your interview later.'), 'OA_TEST');
  assert.equal(emailStage(subject, 'Please complete your online assessment. On Thursday the recruiter wrote: We would like to schedule your interview.'), 'OA_TEST');
  assert.equal(emailStage(subject, 'We cannot schedule your interview yet. Complete your online assessment.'), 'OA_TEST');
  assert.equal(emailStage(subject, 'We are not moving forward with your application after the online assessment. Your interview invitation is cancelled.'), 'REJECTED');
});

test('final hiring decisions are not confused with conditional, negated or quoted offers', async t => {
  const subject = 'Re: Application for Intern: Lalit wagh';
  for (const snippet of [
    'We are pleased to offer you the position of Intern.',
    'We are pleased to offer you the Intern position.',
    'We are happy to offer you an internship with Acme.',
    'Following your interview, are pleased to offer you an internship with our company.\n\nYour monthly stipend will be Rs10,000. Please reply to confirm your acceptance.\n\nBest regards,\nHiring Team',
    'Hi Lalit,\nFollowing your interview, we are pleased to offer you an internship with our company.\nYour monthly stipend will be ₹10,000. Please reply to confirm your acceptance.\nBest regards,\nHiring Team',
    'Hi Lalit, Following your interview, we are pleased to offer you an internship with our company. Your monthly stipend will be ₹10,000. Please reply to confirm your acceptance. Best regards, Hiring Team',
    'We have reviewed your interview. We like offer you internship. Monthly stipend would be 10,000',
    'We are pleased to offer you the Intern position starting May 4, 2027.',
    'Following your assessment and interview, please find your offer letter attached.'
  ]) await t.test(snippet, () => assert.equal(emailStage(subject, snippet), 'OFFER'));
  for (const snippet of [
    'Following your interview, we will not be moving forward with your application.',
    'We are unable to extend a job offer following your interview.',
    'We cannot offer you the position following your interview.',
    'We will not be moving forward with your application. On Thursday the recruiter wrote: Your job offer is attached.'
  ]) await t.test(snippet, () => assert.equal(emailStage(subject, snippet), 'REJECTED'));
  for (const snippet of [
    'If approved, you may receive a job offer.',
    'We are not yet able to send the offer letter.',
    'The offer letter will be prepared after final approval.',
    'If approved, we like offer you internship.',
    'We do not like offer you internship.'
  ]) await t.test(snippet, () => assert.equal(emailStage(subject, snippet), null));
  assert.equal(emailStage('Job offer – Intern', 'Please review the attached document.'), 'OFFER');
  assert.equal(emailStage('Re: Job offer – Intern', 'We are unable to extend a job offer.'), 'REJECTED');
  assert.equal(emailStage(subject, 'We are pleased to offer you the Intern position. On Thursday the recruiter wrote: We are not moving forward with your application.'), 'OFFER');
  assert.equal(emailStage(subject, 'Your interview is scheduled for Monday. On Thursday the recruiter wrote: Your job offer is attached.'), 'INTERVIEW');
});

test('the cold-mail card progresses through assessment, interview and either final outcome without duplicate or backward updates', async t => {
  const diagnostics: string[] = [];
  t.mock.method(console, 'info', (value: string) => { diagnostics.push(value); });
  const app = { id: 'cold-mail', userId: 'owner', companyName: 'Acme', companyDomain: 'acme.test', roleTitle: 'Intern',
    status: 'APPLIED', version: 0, gmailThreadId: 'cold-thread', appliedDate: new Date('2026-12-15T09:00:00Z'),
    lastInboundDate: null as Date | null, nextFollowUpDate: new Date('2026-12-22'), hasReply: false,
    assessmentSubmittedAt: null as Date | null, interviewCompletedAt: null as Date | null, interviewFollowUpAt: null as Date | null, stageDueDate: null as Date | null, isArchived: false };
  interface Event { id: string; applicationId?: string; eventType: string; createdAt: Date; description: string; metadata: Record<string, unknown> }
  const events = new Map<string, Event>(); const threads = gmailThreadStore();
  const transaction = {
    applicationEmailThread: threads.applicationEmailThread,
    $queryRaw: async () => [{ id: app.id }],
    application: { findFirst: async () => ({ ...app }), update: async ({ data }: { data: Record<string, unknown> }) => {
      const { version, ...fields } = data; Object.assign(app, fields);
      if (version && typeof version === 'object' && 'increment' in version && typeof version.increment === 'number') app.version += version.increment;
      return { ...app };
    } },
    timelineEvent: {
      findUnique: async ({ where }: { where: { id: string } }) => events.get(where.id) || null,
      findFirst: async ({ where }: { where: { eventType: { in: string[] } } }) => [...events.values()].filter(event => where.eventType.in.includes(event.eventType)).sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0] || null,
      create: async ({ data }: { data: Event }) => { events.set(data.id, data); return data; },
      update: async ({ where, data }: { where: { id: string }; data: Omit<Event, 'id'> }) => {
        const updated = { ...data, id: where.id }; events.set(where.id, updated); return updated;
      }
    }
  };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: { $transaction: async (fn: (value: typeof transaction) => Promise<unknown>) => fn(transaction) } }],
    ['../config/env.js', { env: {} }],
    ['./crypto.service.js', { cryptoService: { safeDecrypt: (value: string) => value, encrypt: (value: string) => value } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier), previous = require.cache[id], replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./gmail.service.js'), previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { GmailService } = require('./gmail.service.js') as typeof import('./gmail.service.js');
  const service = new GmailService();
  const cached: PreparedApplication[] = [{ ...app, status: 'APPLIED', decryptedCompanyName: 'Acme' }];
  const reply: ExtractedEmailMetadata = { messageId: 'assessment-reply', threadId: 'cold-thread', from: 'recruiter@acme.test', to: 'me@example.test',
    subject: 'Re: Application for Intern: Lalit wagh', snippet: 'Like your profile we are moving forward for the assessment lhase',
    date: new Date('2026-12-17T09:00:00Z'), labels: ['INBOX'], automated: false, bulk: false, companyName: 'Acme', isLikelyJobApplication: true };
  let wireMessage = reply;
  let bodyReads = 0;
  let htmlReply = false;
  let contentPermissionDenied = false;
  const gmail = { users: { messages: { get: async (args: { format: string; id: string; fields?: string }) => {
    assert.equal(args.id, wireMessage.messageId);
    if (args.format === 'full') {
      bodyReads++; assert.equal(args.fields, 'payload');
      if (contentPermissionDenied) throw { code: 403, message: 'Insufficient authentication scopes' };
      const text = htmlReply ? `<p>${wireMessage.snippet}</p><div class="gmail_quote">We are not moving forward with your application.</div>` : wireMessage.snippet;
      return { data: { payload: { mimeType: htmlReply ? 'text/html' : 'text/plain', body: { data: Buffer.from(text).toString('base64url') } } } };
    }
    assert.equal(args.format, 'metadata');
    return { data: { snippet: '', threadId: wireMessage.threadId, labelIds: wireMessage.labels,
      internalDate: String(wireMessage.date.getTime()), payload: { headers: [
        { name: 'From', value: wireMessage.from }, { name: 'To', value: wireMessage.to }, { name: 'Subject', value: wireMessage.subject }
      ] } } };
  } } } } as unknown as gmail_v1.Gmail;
  const fetched = async (message: ExtractedEmailMetadata) => {
    wireMessage = message;
    const metadata = await service.fetchMessageMetadata('owner', message.messageId, gmail);
    assert.ok(metadata); assert.equal(metadata.snippet, '');
    return service.enrichMessageForClassification('owner', 'me@example.test', metadata, cached, gmail);
  };
  const result = await service.processGmailMessage({ id: 'owner', email: 'me@example.test', preferences: {} }, await fetched(reply), cached, new Set<string>());
  assert.equal(result.stageChanged, true); assert.equal(app.status, 'OA_TEST'); assert.equal(app.hasReply, true);
  assert.equal(app.nextFollowUpDate, null); assert.equal(app.version, 1); assert.equal(events.size, 1);
  assert.equal([...events.values()][0].eventType, 'STATUS_CHANGED');
  assert.deepEqual([...events.values()][0].metadata, { source: 'gmail', previousStage: 'APPLIED', newStage: 'OA_TEST' });
  await service.processInboundStageProgression('owner', 'me@example.test', reply, cached);
  assert.equal(app.version, 1); assert.equal(events.size, 1);
  app.assessmentSubmittedAt = new Date('2026-12-17T10:00:00Z'); app.version++;
  events.set('completed-assessment', { id: 'completed-assessment', eventType: 'ASSESSMENT_SUBMITTED', createdAt: app.assessmentSubmittedAt, description: 'Assessment marked as submitted', metadata: { source: 'manual' } });
  const interviewReply = { ...reply, messageId: 'interview-reply', date: new Date('2026-12-17T11:00:00Z'),
    snippet: 'You have successfully completed the online assessment. We would like to schedule your interview for Monday.' };
  htmlReply = true;
  const interview = await service.processGmailMessage({ id: 'owner', email: 'me@example.test', preferences: {} }, await fetched(interviewReply), cached, new Set<string>());
  htmlReply = false;
  assert.equal(interview.stageChanged, true); assert.equal(app.status, 'INTERVIEW');
  assert.equal(app.assessmentSubmittedAt, null); assert.equal(app.version, 3); assert.equal(events.size, 3);
  assert.deepEqual(events.get(gmailEventId('owner', interviewReply.messageId))?.metadata, { source: 'gmail', previousStage: 'OA_TEST', newStage: 'INTERVIEW' });
  await service.processInboundStageProgression('owner', 'me@example.test', interviewReply, cached);
  assert.equal(app.version, 3); assert.equal(events.size, 3);
  await service.processInboundStageProgression('owner', 'me@example.test', { ...reply, messageId: 'later-assessment-copy', date: new Date('2026-12-18T09:00:00Z') }, cached);
  assert.equal(app.status, 'INTERVIEW');
  app.interviewCompletedAt = new Date('2026-12-18T10:00:00Z');
  app.interviewFollowUpAt = new Date('2026-12-22T09:00:00Z'); app.stageDueDate = new Date('2026-12-18T09:00:00Z');
  app.version++;
  events.set('completed-interview', { id: 'completed-interview', eventType: 'INTERVIEW_COMPLETED', createdAt: app.interviewCompletedAt,
    description: 'Interview marked completed', metadata: { source: 'manual' } });
  const pendingDecision = await service.processInboundStageProgression('owner', 'me@example.test', {
    ...reply, messageId: 'possible-offer', date: new Date('2026-12-18T11:00:00Z'), snippet: 'If approved, you may receive a job offer.'
  }, cached);
  assert.equal(pendingDecision.stageChanged, false); assert.equal(app.status, 'INTERVIEW'); assert.ok(app.interviewCompletedAt);
  const completedInterview = { ...app }; const interviewEvents = [...events.entries()];
  const finalReplies = [
    { status: 'OFFER', snippet: 'Following your interview, are pleased to offer you an internship with our company.\n\nYour monthly stipend will be Rs10,000. Please reply to confirm your acceptance.\n\nBest regards,\nHiring Team' },
    { status: 'OFFER', snippet: 'Following your interview, we are pleased to offer you the Intern position.' },
    { status: 'OFFER', snippet: 'Hi Lalit,\nFollowing your interview, we are pleased to offer you an internship with our company.\nYour monthly stipend will be ₹10,000. Please reply to confirm your acceptance.\nBest regards,\nHiring Team' },
    { status: 'OFFER', snippet: 'We have reviewed your interview. We like offer you internship. Monthly stipend would be 10,000' },
    { status: 'REJECTED', snippet: 'Following your interview, we are unable to extend a job offer.' }
  ] as const;
  for (const [caseIndex, finalReply] of finalReplies.entries()) {
    const outcome = finalReply.status;
    Object.assign(app, completedInterview); events.clear();
    for (const [id, event] of interviewEvents) events.set(id, event);
    const decision = { ...reply, messageId: `final-${outcome}-${caseIndex}`, date: new Date('2026-12-19T09:00:00Z'), snippet: finalReply.snippet };
    const final = await service.processGmailMessage({ id: 'owner', email: 'me@example.test', preferences: {} }, await fetched(decision), cached, new Set<string>());
    assert.equal(final.stageChanged, true); assert.equal(app.status, outcome);
    assert.equal(app.interviewCompletedAt, null); assert.equal(app.interviewFollowUpAt, null); assert.equal(app.stageDueDate, null); assert.equal(app.nextFollowUpDate, null);
    assert.deepEqual(events.get(gmailEventId('owner', decision.messageId))?.metadata, { source: 'gmail', previousStage: 'INTERVIEW', newStage: outcome });
    assert.ok(diagnostics.includes(JSON.stringify(gmailStageDiagnostic({
      previewLength: 0, contentLength: decision.snippet.trim().length, detectedStage: outcome, confirmedStage: null,
      currentStage: 'INTERVIEW', resultingStage: outcome, outcome: 'stage_updated'
    }))));
    const version: number = app.version; const eventCount: number = events.size;
    await service.processInboundStageProgression('owner', 'me@example.test', decision, cached);
    assert.equal(app.version, version); assert.equal(events.size, eventCount);
    const older = { ...interviewReply, messageId: `older-after-${outcome}`, date: new Date('2026-12-17T12:00:00Z') };
    await service.processInboundStageProgression('owner', 'me@example.test', older, cached);
    assert.equal(app.status, outcome); assert.equal(app.version, version); assert.equal(events.size, eventCount);
    await service.processInboundStageProgression('owner', 'me@example.test', { ...interviewReply, messageId: `newer-after-${outcome}`, date: new Date('2026-12-20T09:00:00Z') }, cached);
    assert.equal(app.status, outcome, 'closed cards require a user decision to reopen');
    const outbound = { ...decision, messageId: `outgoing-${outcome}`, from: 'me@example.test', labels: ['SENT'], date: new Date('2026-12-21T09:00:00Z') };
    const beforeOutbound = app.version;
    await service.processInboundStageProgression('owner', 'me@example.test', outbound, cached);
    assert.equal(app.status, outcome); assert.equal(app.version, beforeOutbound);
  }
  Object.assign(app, completedInterview); events.clear();
  for (const [id, event] of interviewEvents) events.set(id, event);
  const emptyPreview = await service.processGmailMessage({ id: 'owner', email: 'me@example.test', preferences: {} },
    { ...reply, messageId: 'empty-preview', date: new Date('2026-12-19T12:00:00Z'), snippet: '' }, cached, new Set<string>());
  assert.equal(emptyPreview.stageChanged, false); assert.equal(app.status, 'INTERVIEW');
  assert.equal(diagnostics.at(-1), JSON.stringify(gmailStageDiagnostic({
    previewLength: 0, detectedStage: null, confirmedStage: null,
    currentStage: 'INTERVIEW', resultingStage: 'INTERVIEW', outcome: 'no_stage_detected'
  })));
  const beforeRecovery = events.size;
  const recoveryReply = { ...reply, messageId: 'empty-preview', date: new Date('2026-12-19T12:00:00Z'), snippet: finalReplies[0].snippet };
  const recovered = await service.processGmailMessage({ id: 'owner', email: 'me@example.test', preferences: {} }, await fetched(recoveryReply), cached, new Set<string>());
  assert.equal(recovered.stageChanged, true); assert.equal(app.status, 'OFFER');
  assert.equal(events.size, beforeRecovery, 'recovery updates the old reply event without adding a duplicate');
  assert.equal(events.get(gmailEventId('owner', 'empty-preview'))?.eventType, 'STATUS_CHANGED');
  const recoveredVersion = app.version;
  await service.processInboundStageProgression('owner', 'me@example.test', await fetched(recoveryReply), cached);
  assert.equal(app.version, recoveredVersion);
  // An existing reply cannot override a newer stage explicitly chosen by the user.
  Object.assign(app, completedInterview); events.clear();
  events.set('manual-stage', { id: 'manual-stage', eventType: 'STATUS_CHANGED', createdAt: new Date('2026-12-20T12:00:00Z'), description: 'User chose Interview', metadata: { source: 'manual' } });
  const recoveryId = gmailEventId('owner', recoveryReply.messageId);
  events.set(recoveryId, { id: recoveryId, applicationId: app.id, eventType: 'REPLY_RECEIVED', createdAt: recoveryReply.date, description: 'Recruiter reply', metadata: { source: 'gmail' } });
  const manualVersion = app.version;
  const manualProtected = await service.processInboundStageProgression('owner', 'me@example.test', await fetched(recoveryReply), cached);
  assert.equal(manualProtected.stageChanged, false); assert.equal(app.status, 'INTERVIEW');
  assert.equal(app.version, manualVersion); assert.equal(events.get(recoveryId)?.eventType, 'REPLY_RECEIVED');
  const readsBeforeNoise = bodyReads;
  await service.enrichMessageForClassification('owner', 'me@example.test', { ...reply, from: 'me@example.test', labels: ['SENT'] }, cached, gmail);
  await service.enrichMessageForClassification('owner', 'me@example.test', { ...reply, bulk: true }, cached, gmail);
  await service.enrichMessageForClassification('owner', 'me@example.test', { ...reply, threadId: 'personal', subject: 'Dinner', snippet: 'See you soon' }, [], gmail);
  assert.equal(bodyReads, readsBeforeNoise, 'outgoing, bulk and unrelated content is never fetched');
  contentPermissionDenied = true;
  wireMessage = reply;
  await assert.rejects(service.enrichMessageForClassification('owner', 'me@example.test', { ...reply, snippet: '' }, cached, gmail), /Reconnect Gmail/);
  contentPermissionDenied = false;
  for (const outcome of ['duplicate', 'older_stage', 'terminal_preserved']) {
    assert.ok(diagnostics.some(entry => entry.includes(`"outcome":"${outcome}"`)), outcome);
  }
  const serialized = diagnostics.join('\n');
  for (const privateValue of [reply.subject, reply.from, reply.to, reply.messageId, reply.threadId, reply.snippet, ...finalReplies.map(item => item.snippet)]) {
    assert.equal(serialized.includes(privateValue), false);
  }
});

test('bounded retrieval retries failures, resumes pages, checks archived mail and stops at 500 initial messages', async t => {
  const user = { id: 'a', email: 'a@example.test', encryptedGoogleToken: 'fixture', preferences: { gmailReadAccessVersion: 1 } as Record<string, unknown> };
  let listCalls = 0;
  let historyCalls = 0;
  let failMetadata = true;
  let failHistoryMetadata = false;
  let unmatchedMode = false;
  let failPending = false;
  let expireHistory = false;
  const applicationRows: PreparedApplication[] = [];
  const metadataReads = new Map<string, number>();
  const processed: string[] = [];
  const meta = (id: string): ExtractedEmailMetadata => ({ messageId: id, threadId: id, from: 'jobs@acme.test', to: user.email, subject: 'Interview', snippet: '', date: new Date(), labels: [], automated: false, bulk: false, companyName: 'Acme', isLikelyJobApplication: false });
  const gmail = { users: {
    getProfile: async () => ({ data: { historyId: '100' } }),
    messages: { list: async (args: { maxResults: number; labelIds?: string[]; q?: string }) => {
      listCalls++; assert.equal(args.maxResults, 100); assert.equal(args.labelIds, undefined); assert.equal(args.q, undefined);
      return { data: { messages: Array.from({ length: 100 }, (_, i) => ({ id: `p${listCalls}-${i}` })), nextPageToken: `page${listCalls}` } };
    } },
    history: { list: async (args: { startHistoryId: string; labelId?: string }) => {
      if (expireHistory) throw { code: 404 };
      historyCalls++; assert.equal(args.startHistoryId, historyCalls === 1 ? '100' : String(99 + historyCalls)); assert.equal(args.labelId, undefined);
      return { data: { historyId: String(100 + historyCalls), history: [{ messagesAdded: [{ message: { id: `archived-${historyCalls}` } }] }] } };
    } }
  } };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: {
      user: { findUnique: async () => user }, application: { findMany: async () => applicationRows },
      $executeRaw: async (_parts: TemplateStringsArray, ...values: unknown[]) => { user.preferences.gmailRetrieval = JSON.parse(String(values[0])); return 1; }
    } }],
    ['googleapis', { google: { auth: { OAuth2: class { setCredentials() {} } }, gmail: () => gmail } }],
    ['../config/env.js', { env: {} }],
    ['./crypto.service.js', { cryptoService: { decrypt: () => 'fixture', safeDecrypt: (value: string) => value } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier), previous = require.cache[id], replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./gmail.service.js'), previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { GmailService } = require('./gmail.service.js') as typeof import('./gmail.service.js');
  const service = new GmailService();
  t.mock.method(service, 'enrichMessageForClassification', async (_id: string, _email: string, meta: ExtractedEmailMetadata) => meta);
  t.mock.method(service, 'fetchMessageMetadata', async (_user: string, messageId: string) => {
    metadataReads.set(messageId, (metadataReads.get(messageId) || 0) + 1);
    if (failMetadata && messageId === 'p1-0') throw new Error('Temporary Gmail failure');
    if (failHistoryMetadata && messageId.startsWith('archived-')) throw new Error('Temporary history message failure');
    if (failPending && messageId === 'retry-failure') throw new Error('Temporary pending message failure');
    if (messageId === 'p1-1') return { ...meta(messageId), date: new Date(Date.now() - 46 * 86_400_000) };
    return meta(messageId);
  });
  t.mock.method(service, 'processGmailMessage', async (_user: { id: string }, message: ExtractedEmailMetadata, apps?: PreparedApplication[]) => {
    const defer = message.messageId === 'p1-2' && !processed.includes(message.messageId);
    processed.push(message.messageId);
    return { created: false, updated: false, unmatchedStage: defer || unmatchedMode && message.messageId.startsWith('archived-') && !apps?.length };
  });
  user.preferences.gmailReadAccessVersion = 0;
  await assert.rejects(service.syncMailbox('a', 'lease'), /Reconnect Gmail.*read-only/);
  assert.equal(listCalls, 0); assert.equal(historyCalls, 0);
  user.preferences.gmailReadAccessVersion = 1;
  const first = await service.syncMailbox('a', 'lease');
  assert.equal(first.partial, true); assert.equal(first.hasMore, true); assert.equal(historyCalls, 0);
  assert.equal(retrievalState(user.preferences)?.cursor, '100');
  assert.deepEqual(retrievalState(user.preferences)?.pending?.ids, ['p1-0']);
  failMetadata = false;
  for (let i = 0; i < 4; i++) await service.syncMailbox('a', 'lease');
  const completed = retrievalState(user.preferences);
  assert.equal(listCalls, 5); assert.equal(completed?.snapshotComplete, true); assert.equal(completed?.initialLimitReached, true);
  assert.equal(new Set(processed.filter(id => id.startsWith('p'))).size, 499);
  assert.equal(processed.includes('p1-1'), false);
  assert.equal(processed.filter(id => id === 'p1-2').length, 2);
  assert.ok(processed.some(id => id.startsWith('archived-')));
  await service.syncMailbox('a', 'lease'); assert.equal(listCalls, 5);
  const beforeFailure = retrievalState(user.preferences)?.cursor;
  failHistoryMetadata = true;
  const failedDelta = await service.syncMailbox('a', 'lease');
  assert.equal(failedDelta.partial, true);
  assert.equal(retrievalState(user.preferences)?.cursor, beforeFailure);
  assert.equal(retrievalState(user.preferences)?.pending?.kind, 'history');
  failHistoryMetadata = false;
  const retriedDelta = await service.syncMailbox('a', 'lease');
  assert.equal(retriedDelta.partial, false);
  assert.notEqual(retrievalState(user.preferences)?.cursor, beforeFailure);
  unmatchedMode = true;
  const unmatched = await service.syncMailbox('a', 'lease');
  assert.equal(unmatched.needsReview, true); assert.equal(unmatched.unmatchedCount, 1); assert.equal(unmatched.hasMore, false);
  const retainedId = retrievalState(user.preferences)?.unmatchedIds?.[0]; assert.ok(retainedId);
  assert.equal(metadataReads.get(retainedId), 1);
  await service.syncMailbox('a', 'lease'); assert.equal(metadataReads.get(retainedId), 1);
  applicationRows.push({ id: 'added', companyName: 'Acme', decryptedCompanyName: 'Acme', companyDomain: 'acme.test', roleTitle: 'Engineer', status: 'APPLIED', gmailThreadId: null });
  const matched = await service.syncMailbox('a', 'lease');
  assert.equal(matched.needsReview, false); assert.equal(matched.unmatchedCount, 0);
  assert.equal(metadataReads.get(retainedId), 2);
  const checkpoint = retrievalState(user.preferences); assert.ok(checkpoint);
  user.preferences.gmailRetrieval = { ...checkpoint, unmatchedIds: ['old-unmatched'], unmatchedRetryKey: 'old-revision', pending: { kind: 'history', ids: ['retry-failure'], nextCursor: 'must-not-advance' } };
  failPending = true;
  const interrupted = await service.syncMailbox('a', 'lease');
  assert.equal(interrupted.partial, true);
  assert.deepEqual(retrievalState(user.preferences)?.pending?.ids, ['retry-failure']);
  assert.equal(retrievalState(user.preferences)?.cursor, checkpoint.cursor);
  assert.equal(retrievalState(user.preferences)?.unmatchedIds?.length, 0);
  failPending = false;
  user.preferences.gmailRetrieval = { ...checkpoint, classificationVersion: undefined };
  const beforeUpgrade = listCalls;
  await service.syncMailbox('a', 'lease');
  assert.equal(listCalls, beforeUpgrade + 1);
  assert.equal(retrievalState(user.preferences)?.classificationVersion, 3);
  assert.equal(retrievalState(user.preferences)?.snapshotPages, 1);
  await service.syncMailbox('a', 'lease');
  assert.equal(retrievalState(user.preferences)?.snapshotPages, 2);
  user.preferences.gmailRetrieval = { ...checkpoint, unmatchedIds: ['retain-through-recovery'] };
  expireHistory = true;
  await service.syncMailbox('a', 'lease');
  assert.deepEqual(retrievalState(user.preferences)?.unmatchedIds, ['retain-through-recovery']);
  assert.equal(retrievalState(user.preferences)?.snapshotComplete, false);
});

test('fresh locked stages resist older messages, acknowledgements retain reminders, retries deduplicate and ambiguous roles stay unmatched', async t => {
  const app = { id: 'app', userId: 'a', companyName: 'Acme', companyDomain: 'acme.test', roleTitle: 'Software Engineer', status: 'APPLIED', gmailThreadId: 'thread', appliedDate: new Date('2026-01-01'), lastInboundDate: null as Date | null, nextFollowUpDate: new Date('2026-02-01'), hasReply: false,
    interviewCompletedAt: null as Date | null, interviewFollowUpAt: null as Date | null, stageDueDate: null as Date | null };
  const events = new Map<string, { description: string; metadata: unknown; createdAt: Date; eventType: string }>();
  const threads = gmailThreadStore();
  const transaction = {
    applicationEmailThread: threads.applicationEmailThread,
    $queryRaw: async () => [{ id: 'app' }],
    application: { findFirst: async () => ({ ...app }), update: async (args: { data: Record<string, unknown> }) => Object.assign(app, args.data) },
    timelineEvent: {
      findFirst: async (args: { where: { eventType: { in: string[] } } }) => [...events.values()].filter(event => args.where.eventType.in.includes(event.eventType)).sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0] || null,
      findUnique: async (args: { where: { id: string } }) => events.get(args.where.id),
      create: async (args: { data: { id: string; description: string; metadata: unknown; createdAt: Date; eventType: string } }) => { events.set(args.data.id, args.data); return args.data; }
    }
  };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: { $transaction: async (fn: (value: typeof transaction) => Promise<unknown>) => fn(transaction) } }],
    ['../config/env.js', { env: {} }],
    ['./crypto.service.js', { cryptoService: { safeDecrypt: (value: string) => value, encrypt: (value: string) => `encrypted:${Buffer.from(value).toString('base64')}` } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier), previous = require.cache[id], replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./gmail.service.js'), previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { GmailService } = require('./gmail.service.js') as typeof import('./gmail.service.js');
  const service = new GmailService();
  const cached: PreparedApplication[] = [{ ...app, status: 'APPLIED', decryptedCompanyName: 'Acme' }];
  assert.equal(service.parsePortalApplication('jobs@naukri.com', 'me@example.test', 'Application for Software Engineer at NashTech has been received').companyName, 'NashTech');
  assert.equal(service.parsePortalApplication('jobs@indeed.com', 'me@example.test', 'Application submitted', 'The following items were sent to Acme. Good luck').roleTitle, 'Role not specified');
  assert.equal(service.parsePortalApplication('careers@google.com', 'me@example.test', 'Thank you for applying to Google').companyName, 'Google');
  const message: ExtractedEmailMetadata = { messageId: 'ack', threadId: 'thread', from: 'jobs@acme.test', to: 'me@example.test', subject: 'Application received', snippet: '', date: new Date('2026-01-02'), labels: [], automated: true, bulk: false, companyName: 'Acme', isLikelyJobApplication: true };
  await service.processInboundStageProgression('a', 'me@example.test', message, cached);
  assert.equal(app.hasReply, false); assert.ok(app.nextFollowUpDate);
  const interview = { ...message, messageId: 'interview', subject: 'Software Engineer interview invitation', date: new Date('2026-01-05') };
  await service.processInboundStageProgression('a', 'me@example.test', interview, cached);
  assert.equal(app.status, 'INTERVIEW'); assert.equal(app.nextFollowUpDate, null);
  await service.processInboundStageProgression('a', 'me@example.test', { ...message, messageId: 'oa', subject: 'Complete your online assessment', date: new Date('2026-01-03') }, cached);
  await service.processInboundStageProgression('a', 'me@example.test', interview, cached);
  assert.equal(app.status, 'INTERVIEW'); assert.equal(events.size, 2);
  await service.processInboundStageProgression('a', 'me@example.test', { ...message, messageId: 'general', subject: 'Acme application update', snippet: 'Thank you for contacting our recruiting team.', automated: false, date: new Date('2026-01-10') }, cached);
  await service.processInboundStageProgression('a', 'me@example.test', { ...message, messageId: 'rejection', subject: 'Your application outcome', snippet: 'We will not be moving forward with your application.', date: new Date('2026-01-08') }, cached);
  assert.equal(app.status, 'REJECTED'); assert.equal(app.lastInboundDate?.toISOString(), new Date('2026-01-10').toISOString());
  assert.equal(events.size, 4);
  for (const event of events.values()) { assert.ok(event.description.startsWith('encrypted:')); assert.equal(JSON.stringify(event.metadata).includes('acme'), false); }
  const roles = [...cached, { ...cached[0], id: 'other', roleTitle: 'Data Engineer', gmailThreadId: 'other-thread' }];
  assert.equal(await service.findMatchingApplication('a', { ...message, threadId: 'new', subject: 'Acme interview' }, roles), null);
  assert.equal((await service.findMatchingApplication('a', { ...message, threadId: 'new', subject: 'Acme Data Engineer interview' }, roles))?.id, 'other');
  assert.equal((await service.findMatchingApplication('a', { ...message, subject: 'Complete your online assessment' }, cached))?.id, app.id);
  assert.equal(await service.findMatchingApplication('a', { ...message, threadId: 'new', subject: 'Data Engineer application outcome', snippet: 'We will not be moving forward with your application.' }, cached), null);
  assert.equal(await service.findMatchingApplication('a', { ...message, subject: 'Data Engineer application outcome' }, cached), null);
  app.status = 'APPLIED';
  events.set('manual', { eventType: 'STATUS_CHANGED', createdAt: new Date('2026-01-20'), description: 'manual', metadata: {} });
  await service.processInboundStageProgression('a', 'me@example.test', { ...interview, messageId: 'stale-after-manual', date: new Date('2026-01-15') }, cached);
  assert.equal(app.status, 'APPLIED');
  app.status = 'OA_TEST';
  await service.processInboundStageProgression('a', 'me@example.test', { ...message, messageId: 'assessment-confirmed', subject: 'Complete your online assessment', date: new Date('2026-01-25') }, cached);
  await service.processInboundStageProgression('a', 'me@example.test', { ...message, messageId: 'older-rejection', subject: 'Application unsuccessful', date: new Date('2026-01-24') }, cached);
  assert.equal(app.status, 'OA_TEST');
  assert.deepEqual(await service.processGmailMessage({ id: 'a', email: 'me@example.test', preferences: {} }, message, cached, new Set(['thread'])), { created: false, updated: false });
  const shortReply = { ...message, messageId: 'short-reply', subject: 'Re: Hello', snippet: 'Thanks, Tuesday works.', automated: false, date: new Date('2026-01-26') };
  app.hasReply = false;
  app.nextFollowUpDate = new Date('2026-02-01');
  assert.equal((await service.processInboundStageProgression('a', 'me@example.test', { ...shortReply, threadId: 'different' }, cached)).updated, false);
  assert.equal((await service.processInboundStageProgression('a', 'me@example.test', { ...shortReply, automated: true }, cached)).updated, false);
  assert.equal(app.hasReply, false);
  assert.equal((await service.processInboundStageProgression('a', 'me@example.test', shortReply, cached)).updated, true);
  assert.equal(app.status, 'OA_TEST');
  assert.equal(app.hasReply, true);
  assert.equal(app.nextFollowUpDate, null);
  assert.equal((await service.processInboundStageProgression('a', 'me@example.test', shortReply, cached)).updated, false);
  assert.equal((await service.findMatchingApplication('a', { ...shortReply, subject: 'Re: Application for SDE at Acme' }, cached))?.id, app.id);
  assert.equal((await service.findMatchingApplication('a', { ...shortReply, subject: 'Re: Application for SWE at Acme' }, cached))?.id, app.id);
  assert.equal(await service.findMatchingApplication('a', { ...shortReply, subject: 'Re: Application for Product Designer at Acme' }, cached), null);
  const outbound = { ...message, labels: ['SENT'], from: 'me@example.test', to: 'Recruiter <recruiter@gmail.com>', subject: 'Application for Software Engineer' };
  assert.deepEqual(await service.processGmailMessage({ id: 'a', email: outbound.from, preferences: {} }, outbound, cached, new Set()), {
    created: false, updated: false, unmatchedStage: true, reviewReason: 'unknown_company'
  });
  assert.equal(service['inferCompanyFromRecipient'](outbound.to, 'Application for Software Engineer at Acme Labs').companyName, 'Acme Labs');
  for (const subject of ['Developer API question', 'Application crash report', 'Role permissions request', 'Re: Application for Software Engineer']) {
    assert.deepEqual(await service.processGmailMessage({ id: 'a', email: outbound.from, preferences: {} },
      { ...outbound, subject, to: 'support@vendor.test' }, cached, new Set()), { created: false, updated: false }, subject);
  }
  assert.equal(service['evaluateJobApplicationSignals']('Application for Software Engineer at Acme'), true);
  assert.equal(service['evaluateJobApplicationSignals']('Resume for Backend Engineer'), true);
  assert.equal(service['evaluateJobApplicationSignals']('Application for Technical Support Engineer'), true);

  app.status = 'INTERVIEW';
  app.interviewCompletedAt = new Date('2026-02-01');
  app.interviewFollowUpAt = new Date('2026-02-08');
  events.set('new-check-in', { eventType: 'INTERVIEW_FOLLOW_UP_UPDATED', description: 'manual', metadata: {}, createdAt: new Date('2026-02-02T12:00:00Z') });
  await service.processInboundStageProgression('a', 'me@example.test',
    { ...shortReply, messageId: 'reply-before-completion', date: new Date('2026-01-31') }, cached);
  assert.ok(app.interviewFollowUpAt);
  await service.processInboundStageProgression('a', 'me@example.test',
    { ...shortReply, messageId: 'post-interview-reply', date: new Date('2026-02-02') }, cached);
  assert.ok(app.interviewFollowUpAt, 'a check-in scheduled after an email must survive processing that email');
  await service.processInboundStageProgression('a', 'me@example.test',
    { ...shortReply, messageId: 'reply-after-check-in', date: new Date('2026-02-02T18:00:00Z') }, cached);
  assert.equal(app.interviewFollowUpAt, null);
  assert.ok(app.interviewCompletedAt);

  const nextRound = { ...message, messageId: 'next-interview', subject: 'Software Engineer interview invitation',
    snippet: 'Your next round is scheduled for February 5, 2026 at 14:30 UTC.', date: new Date('2026-02-03') };
  await service.processInboundStageProgression('a', 'me@example.test', nextRound, cached);
  assert.equal(app.status, 'INTERVIEW');
  assert.equal(app.interviewCompletedAt, null);
  assert.equal(app.stageDueDate?.toISOString(), '2026-02-05T14:30:00.000Z');
  app.interviewCompletedAt = new Date('2026-02-06');
  await service.processInboundStageProgression('a', 'me@example.test', nextRound, cached);
  assert.ok(app.interviewCompletedAt, 'replayed invitation must not reopen the interview');
});
