import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } }).outputText;
  return `data:text/javascript;base64,${Buffer.from(output).toString('base64')}`;
}
const presentation = moduleUrl('../src/features/kanban/pipelinePresentation.ts');
const { applicationAge, filterApplicationList, formatApplicationDate, nextApplicationAction } = await import(moduleUrl('../src/features/applications/listPresentation.ts', [["from '../kanban/pipelinePresentation.js'", `from '${presentation}'`]]));
const app = (id, changes = {}) => ({ id, companyName: id, roleTitle: 'Developer', status: 'APPLIED', priority: 'MEDIUM', location: null, appliedDate: '2026-11-01T00:00:00Z', followUpCount: 0, hasReply: false, ...changes });
const now = Date.parse('2026-11-29T00:00:00Z');

test('next action uses actual follow-up and stage dates rather than application age', () => {
  assert.equal(nextApplicationAction(app('old'), now), null);
  assert.equal(nextApplicationAction(app('due', { nextFollowUpDate: '2026-11-28' }), now).overdue, true);
  assert.equal(nextApplicationAction(app('future', { nextFollowUpDate: '2026-12-05' }), now).overdue, false);
  assert.equal(nextApplicationAction(app('reply', { hasReply: true, nextFollowUpDate: '2026-11-01' }), now), null);
  for (const status of ['OFFER', 'REJECTED', 'GHOSTED']) assert.equal(nextApplicationAction(app(status, { status, nextFollowUpDate: '2026-11-01', stageDueDate: '2026-11-02' }), now), null);
  const interview = app('interview', { status: 'INTERVIEW', stageDueDate: '2026-12-03', nextFollowUpDate: '2026-12-01' });
  assert.equal(nextApplicationAction(interview, now).label, 'Follow-up');
  assert.equal(nextApplicationAction({ ...interview, hasReply: true }, now).label, 'Interview');
  assert.equal(nextApplicationAction(app('invalid', { nextFollowUpDate: 'invalid', stageDueDate: 'invalid' }), now), null);
  const assessment = app('oa', { status: 'OA_TEST', stageDueDate: '2026-11-25T16:00:00Z', nextFollowUpDate: '2026-11-28' });
  assert.equal(nextApplicationAction(assessment, now).label, 'Assessment');
  assert.equal(nextApplicationAction({ ...assessment, assessmentSubmittedAt: '2026-11-26' }, now), null);
  assert.equal(nextApplicationAction({ ...assessment, assessmentSubmittedAt: null }, now).label, 'Assessment');
  const completed = { ...interview, interviewCompletedAt: '2026-11-28T16:00:00Z', hasReply: true };
  assert.equal(nextApplicationAction(completed, now), null);
  assert.equal(nextApplicationAction({ ...completed, interviewFollowUpAt: '2026-12-05' }, now).label, 'Interview follow-up');
  const resumed = app('resumed', { hasReply: true, lastInboundDate: '2026-11-20', nextFollowUpDate: '2026-11-28' });
  assert.equal(nextApplicationAction(resumed, now).label, 'Follow-up');
  assert.equal(nextApplicationAction({ ...resumed, lastInboundDate: '2026-11-29' }, now), null);
});
test('list filters combine search, status and priority and sort upcoming actions without mutating source data', () => {
  const rows = [app('Zulu', { location: 'Pune', priority: 'HIGH', status: 'INTERVIEW', stageDueDate: '2026-12-03' }),
    app('Alpha', { location: 'Pune', priority: 'HIGH', nextFollowUpDate: '2026-11-30' }), app('Beta', { status: 'REJECTED', nextFollowUpDate: '2026-11-01' })];
  const base = { search: '', status: 'ALL', priority: null, sort: 'newest' };
  assert.deepEqual(filterApplicationList(rows, { ...base, search: 'pune', status: 'INTERVIEW', priority: 'HIGH' }).map(row => row.id), ['Zulu']);
  assert.deepEqual(filterApplicationList(rows, { ...base, sort: 'deadline' }).map(row => row.id), ['Alpha', 'Zulu', 'Beta']);
  assert.deepEqual(filterApplicationList(rows, { ...base, sort: 'company' }).map(row => row.id), ['Alpha', 'Beta', 'Zulu']);
  assert.deepEqual(rows.map(row => row.id), ['Zulu', 'Alpha', 'Beta']);
});
test('missing and malformed dates display a useful fallback instead of Invalid Date', () => {
  for (const value of ['', null, undefined, 'invalid']) assert.equal(formatApplicationDate(value), 'Date unavailable');
  assert.equal(applicationAge('invalid', now), 'Date unavailable');
  assert.equal(applicationAge('2026-11-29T00:00:00Z', now), 'Today');
  assert.equal(applicationAge('2026-11-28T00:00:00Z', now), 'Yesterday');
  assert.equal(applicationAge('2026-12-03T00:00:00Z', now), 'Upcoming');
});
