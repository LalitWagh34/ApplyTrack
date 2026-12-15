import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replaceAll(from, to);
  return `data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext
  } }).outputText).toString('base64')}`;
}
const datesUrl = moduleUrl('../src/features/applications/utils/applicationDates.ts');
const { localDateFields, serializeAppliedDate } = await import(datesUrl);
const { draftFromApplication, reviewApplicationDraft } = await import(moduleUrl('../src/features/applications/components/applicationDraft.ts', [
  ["from '../utils/applicationDates.js'", `from '${datesUrl}'`]
]));
const pipelineUrl = moduleUrl('../src/features/kanban/pipelinePresentation.ts');
const listUrl = moduleUrl('../src/features/applications/listPresentation.ts', [["from '../kanban/pipelinePresentation.js'", `from '${pipelineUrl}'`]]);
const { applicationAge } = await import(listUrl);
const { getInsights, getInsightsActions } = await import(moduleUrl('../src/features/analytics/insightsPresentation.ts', [
  ["from '../kanban/pipelinePresentation.js'", `from '${pipelineUrl}'`], ["from '../applications/listPresentation.js'", `from '${listUrl}'`]
]));
function timezone(t, zone) {
  const previous = process.env.TZ; process.env.TZ = zone;
  t.after(() => { if (previous === undefined) Reflect.deleteProperty(process.env, 'TZ'); else process.env.TZ = previous; });
}
const now = new Date('2026-12-15T12:00:00Z');

test('a historical applied day round-trips in the browser timezone rather than shifting at UTC midnight', t => {
  timezone(t, 'Asia/Kolkata');
  const instant = serializeAppliedDate('2026-11-15', now);
  assert.equal(instant, '2026-11-14T18:30:00.000Z');
  assert.equal(localDateFields(instant).date, '2026-11-15');
  assert.equal(serializeAppliedDate('2026-12-15', now), '2026-12-14T18:30:00.000Z');
});

test('future, blank and impossible applied dates produce actionable errors', t => {
  timezone(t, 'Asia/Kolkata');
  assert.throws(() => serializeAppliedDate('2026-12-16', now), /future/);
  assert.throws(() => serializeAppliedDate('', now), /Choose when you applied/);
  assert.throws(() => serializeAppliedDate('2026-02-30', now), /valid calendar date/);
  assert.throws(() => serializeAppliedDate('2026-02-29', now), /valid calendar date/);
});

test('applied dates remain calendar-correct across daylight-saving and reject skipped days', t => {
  timezone(t, 'America/New_York');
  assert.equal(serializeAppliedDate('2026-03-08', now), '2026-03-08T05:00:00.000Z');
  assert.equal(serializeAppliedDate('2026-03-09', now), '2026-03-09T04:00:00.000Z');
  process.env.TZ = 'Pacific/Apia';
  assert.throws(() => serializeAppliedDate('2011-12-30', now), /does not exist/);
});

test('application age and Insights use the original date and an already-due first reminder', t => {
  timezone(t, 'Asia/Kolkata');
  const appliedDate = serializeAppliedDate('2026-11-15', now);
  const row = { id: 'historical', companyName: 'Example', roleTitle: 'Engineer', status: 'APPLIED', priority: 'MEDIUM',
    hasReply: false, followUpCount: 0, appliedDate, nextFollowUpDate: new Date(Date.parse(appliedDate) + 7 * 86400000).toISOString() };
  assert.match(applicationAge(appliedDate, now.getTime()), /^30d ago$/);
  assert.equal(getInsights([row], 'all', now.getTime()).total, 1);
  assert.equal(getInsights([row], '7', now.getTime()).total, 0);
  assert.equal(getInsightsActions([row], now.getTime()).dueFollowUps, 1);
});

test('conflict review preserves an edited original date and adopts the latest date for notes-only changes', t => {
  timezone(t, 'Asia/Kolkata');
  const baseline = { id: 'a', companyName: 'Example', roleTitle: 'Engineer', status: 'APPLIED', priority: 'MEDIUM', notes: 'Original', appliedDate: '2026-11-20T04:30:12.345Z' };
  const latest = { ...baseline, appliedDate: '2026-11-21T04:30:12.345Z' };
  const draft = { ...draftFromApplication(baseline), notes: 'My unsaved notes' };
  assert.equal(reviewApplicationDraft(baseline, latest, draft).appliedOn, '2026-11-21');
  assert.equal(reviewApplicationDraft(baseline, latest, { ...draft, appliedOn: '2026-11-01' }).appliedOn, '2026-11-01');
});
