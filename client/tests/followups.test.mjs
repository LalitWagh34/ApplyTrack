import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  return `data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React }
  }).outputText).toString('base64')}`;
}
const presentation = moduleUrl('../src/features/followups/followupsPresentation.ts');
const { filterFollowUps, followUpDueLabel } = await import(presentation);
const imports = [["from 'react'", `from '${import.meta.resolve('react')}'`], ["from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`]];
const loading = moduleUrl('../src/components/ui/WorkspaceLoading.tsx', imports);
const { FollowUpRadarView } = await import(moduleUrl('../src/features/followups/components/FollowUpRadarView.tsx', [...imports,
  ["from '../followupsPresentation.js'", `from '${presentation}'`],
  ["from '../../../components/ui/WorkspaceLoading.js'", `from '${loading}'`],
  ["from '../../../components/ui/CompanyLogo.js'", "from 'data:text/javascript,export const CompanyLogo = () => null;'" ]]));
const config = 'data:text/javascript,export const API_BASE_URL = "/api"; export const API_ENDPOINTS = { FOLLOWUPS: "/followups" };';
const settings = 'data:text/javascript,export const aiSettings = { get: () => ({mode: "template"}), notifyUsageUpdated: () => {} };';
const aiRequest = moduleUrl('../src/features/ai/aiRequest.ts');
const { followupsApi } = await import(moduleUrl('../src/features/followups/api/followupsApi.ts', [
  ["from '../../ai/aiRequest.js'", `from '${aiRequest}'`],
  ["from '../../../config/api.config.js'", `from '${config}'`], ["from '../../ai/aiSettings.js'", `from '${settings}'`]
]));
const now = new Date(2026, 10, 29, 12).getTime();
const row = (id, days = 0) => ({ applicationId: id, companyName: id, roleTitle: 'Frontend engineer', appliedDate: '2026-10-01', followUpCount: 1, nextFollowUpDate: new Date(now - days * 86400000).toISOString() });
const base = { pendingFollowUps: [], search: '', onSearch() {}, onRefresh() {}, onOpenDraft() {}, async onDismiss() {} };
const render = props => renderToStaticMarkup(createElement(FollowUpRadarView, { ...base, ...props }));

test('follow-ups sort by reminder date rather than application age; search covers company and role', () => {
  const rows = [row('Today'), row('Oldest', 8), row('Yesterday', 1), { ...row('Unknown'), nextFollowUpDate: 'invalid' }];
  assert.deepEqual(filterFollowUps(rows, '').map(value => value.applicationId), ['Oldest', 'Yesterday', 'Today', 'Unknown']);
  assert.deepEqual(filterFollowUps(rows, ' OLDEST ').map(value => value.applicationId), ['Oldest']);
  assert.equal(filterFollowUps(rows, 'frontend').length, 4);
  assert.equal(rows[0].applicationId, 'Today');
  assert.equal(followUpDueLabel(row('x', 8).nextFollowUpDate, now), '8 days overdue');
  assert.equal(followUpDueLabel(row('x').nextFollowUpDate, now), 'Due today');
  assert.equal(followUpDueLabel('invalid', now), 'Due date unavailable');
});

test('loading and failure never show a successful empty state; stale reminders remain visible with warning', () => {
  const pending = render({ loading: true });
  assert.match(pending, /Loading your follow-ups/); assert.doesNotMatch(pending, /No follow-ups due/);
  const failed = render({ error: 'Unavailable' });
  assert.match(failed, /role="alert"/); assert.doesNotMatch(failed, /No follow-ups due/);
  const stale = render({ error: 'Unavailable', pendingFollowUps: [row('Acme')] });
  assert.match(stale, /Showing previously loaded reminders/); assert.match(stale, /Acme/);
  assert.match(render({}), /No follow-ups due/);
});

test('rows show real reminder dates and attempt; unmatched search is distinct from no due reminders', () => {
  const html = render({ pendingFollowUps: [row('Acme')] });
  assert.match(html, /Follow-up #2/); assert.match(html, /Prepare draft/); assert.match(html, /Snooze 7 days/);
  assert.doesNotMatch(html, /90%|Dormant|1-Click Draft|Follow-Up Radar/);
  const filtered = render({ pendingFollowUps: [row('Acme')], search: 'missing' });
  assert.match(filtered, /No matching follow-ups/); assert.doesNotMatch(filtered, /No follow-ups due/);
});

function setup(t, response) {
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => 'fixture' } });
  t.after(() => oldStorage ? Object.defineProperty(globalThis, 'localStorage', oldStorage) : Reflect.deleteProperty(globalThis, 'localStorage'));
  return t.mock.method(globalThis, 'fetch', response);
}

test('Radar leaves assessment deadlines and submission actions in the Assessment section', () => {
  const assessment = { id: 'assessment', companyName: 'Assessment Company', roleTitle: 'Engineer', status: 'OA_TEST', stageDueDate: '2026-01-01T16:00:00Z' };
  const view = application => render({ applications: [application] });
  assert.doesNotMatch(view(assessment), /Assessment deadlines|Mark submitted|Assessment Company/);
  assert.doesNotMatch(view({ ...assessment, assessmentSubmittedAt: '2026-01-02T12:00:00Z' }), /Assessment Company/);
  assert.doesNotMatch(view({ ...assessment, assessmentSubmittedAt: null }), /Mark submitted/);
});

test('Radar replaces a completed interview appointment with its optional check-in', () => {
  const interview = { id: 'interview', companyName: 'Acme', roleTitle: 'Engineer', status: 'INTERVIEW', stageDueDate: '2026-12-10T16:00:00Z' };
  const view = application => render({ applications: [application], onOpenInterview() {} });
  assert.match(view(interview), /Open interview/);
  const completed = { ...interview, interviewCompletedAt: '2026-12-10T17:00:00Z' };
  assert.doesNotMatch(view(completed), /Open interview|Manage check-in/);
  const scheduled = view({ ...completed, interviewFollowUpAt: '2026-12-17T00:00:00Z' });
  assert.match(scheduled, /Manage check-in/);
  assert.doesNotMatch(scheduled, /Open interview/);
});

test('pending API rejects failures and malformed payloads instead of returning an empty list', async t => {
  const fetch = setup(t, async () => new Response('{"error":"unavailable"}', { status: 503 }));
  await assert.rejects(followupsApi.getPending(), /Unable to load/);
  fetch.mock.mockImplementation(async () => new Response('{"data":[null]}'));
  await assert.rejects(followupsApi.getPending(), /Invalid follow-ups/);
  fetch.mock.mockImplementation(async () => new Response(JSON.stringify({ data: [row('Acme')] })));
  assert.equal((await followupsApi.getPending())[0].applicationId, 'Acme');
});

test('snooze and mark-sent reject HTTP failures; snooze requires a confirmed date', async t => {
  const fetch = setup(t, async () => new Response('{}', { status: 500 }));
  await assert.rejects(followupsApi.dismiss('a'), /Unable to snooze/);
  await assert.rejects(followupsApi.markSent('a', 'Fixture message', 'fixture-request', 0), /Unable to log/);
  fetch.mock.mockImplementation(async () => new Response('{"data":{}}'));
  await assert.rejects(followupsApi.dismiss('a'), /Could not confirm/);
  const nextFollowUpDate = new Date(now + 7 * 86400000).toISOString();
  fetch.mock.mockImplementation(async () => new Response(JSON.stringify({ data: { nextFollowUpDate, version: 2 } })));
  assert.deepEqual(await followupsApi.dismiss('a', 7, 1), { nextFollowUpDate, version: 2 });
  assert.equal(JSON.parse(fetch.mock.calls.at(-1).arguments[1].body).snoozeDays, 7);
  assert.equal(JSON.parse(fetch.mock.calls.at(-1).arguments[1].body).expectedVersion, 1);
  fetch.mock.mockImplementation(async () => new Response(JSON.stringify({ error: 'This application changed. Refresh before snoozing its reminder.' }), { status: 409 }));
  await assert.rejects(followupsApi.dismiss('a', 7, 1), /application changed/);
  fetch.mock.mockImplementation(async () => new Response('{}'));
  await followupsApi.markSent('a', 'My edited message', 'stable-confirmation', 0, 2);
  assert.deepEqual(JSON.parse(fetch.mock.calls.at(-1).arguments[1].body), {
    draftBody: 'My edited message', requestId: 'stable-confirmation', expectedFollowUpCount: 0, expectedVersion: 2
  });
});
