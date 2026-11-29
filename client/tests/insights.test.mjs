import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React } }).outputText;
  return `data:text/javascript;base64,${Buffer.from(output).toString('base64')}`;
}
const pipeline = moduleUrl('../src/features/kanban/pipelinePresentation.ts');
const list = moduleUrl('../src/features/applications/listPresentation.ts', [["from '../kanban/pipelinePresentation.js'", `from '${pipeline}'`]]);
const presentation = moduleUrl('../src/features/analytics/insightsPresentation.ts', [["from '../kanban/pipelinePresentation.js'", `from '${pipeline}'`], ["from '../applications/listPresentation.js'", `from '${list}'`]]);
const { getInsights, getInsightsActions, actionTiming } = await import(presentation);
const { filterApplicationList } = await import(list);
const imports = [["from 'react'", `from '${import.meta.resolve('react')}'`], ["from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`]];
const charts = moduleUrl('../src/features/analytics/components/InsightsCharts.tsx', [...imports, ["from '../insightsPresentation.js'", `from '${presentation}'`]]);
const actions = moduleUrl('../src/features/applications/components/ActionFirstDashboard.tsx', [...imports,
  ["from '../../analytics/insightsPresentation.js'", `from '${presentation}'`], ["from '../listPresentation.js'", `from '${list}'`],
  ["from '../../../components/ui/CompanyLogo.js'", "from 'data:text/javascript,export const CompanyLogo = () => null;'" ]]);
const loading = moduleUrl('../src/components/ui/WorkspaceLoading.tsx', imports);
const { AnalyticsView } = await import(moduleUrl('../src/features/analytics/components/AnalyticsView.tsx', [...imports,
  ["from '../insightsPresentation.js'", `from '${presentation}'`], ["from './InsightsCharts.js'", `from '${charts}'`],
  ["from '../../applications/components/ActionFirstDashboard.js'", `from '${actions}'`], ["from '../../../components/ui/WorkspaceLoading.js'", `from '${loading}'`]]));
const now = new Date(2026, 10, 29, 12).getTime();
const date = (days, hour = 10) => { const value = new Date(now); value.setDate(value.getDate() - days); value.setHours(hour, 0, 0, 0); return value.toISOString(); };
const app = (id, changes = {}) => ({ id, companyName: id, roleTitle: 'Developer', status: 'APPLIED', priority: 'MEDIUM', appliedDate: date(2), hasReply: false, followUpCount: 0, ...changes });

test('every stage including Ghosted contributes to the same total and bar chart cohort', () => {
  const stages = ['APPLIED', 'OA_TEST', 'INTERVIEW', 'OFFER', 'REJECTED', 'GHOSTED'];
  const rows = stages.map((status, index) => app(status, { status, appliedDate: date(index + 1), hasReply: index < 2 }));
  const data = getInsights(rows, 'all', now);
  assert.equal(data.total, 6); assert.equal(data.statuses.reduce((sum, status) => sum + status.count, 0), 6);
  assert.equal(data.statuses.find(status => status.id === 'GHOSTED').count, 1);
  assert.equal(data.replies, 2); assert.equal(data.replyRate, 33);
  assert.equal(data.buckets.reduce((sum, bucket) => sum + bucket.count, 0), data.total);
  assert.deepEqual(rows.map(row => row.id), stages);
});
test('date ranges include local calendar boundaries and today while excluding future and malformed application dates', () => {
  const start = new Date(now); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - 6);
  const rows = [app('boundary', { appliedDate: start.toISOString() }), app('before', { appliedDate: new Date(start.getTime() - 1).toISOString() }),
    app('right-now', { appliedDate: new Date(now).toISOString() }), app('future', { appliedDate: date(-1) }), app('invalid', { appliedDate: 'invalid' }), app('older', { appliedDate: date(29) })];
  const week = getInsights(rows, '7', now);
  assert.deepEqual(week.rows.map(row => row.id), ['boundary', 'right-now']); assert.equal(week.excludedDates, 2);
  assert.equal(week.buckets.length, 7); assert.equal(week.buckets.reduce((sum, bucket) => sum + bucket.count, 0), 2);
  assert.equal(getInsights(rows, '30', now).total, 4);
  assert.equal(getInsights([], 'all', now).replyRate, null);
});
test('chart buckets partition a long all-time history without dropping older applications or duplicating boundary records', () => {
  const rows = Array.from({ length: 300 }, (_, index) => app(String(index), { appliedDate: date(index * 3) }));
  const data = getInsights(rows, 'all', now);
  assert.equal(data.buckets.length, 6); assert.equal(data.buckets.reduce((sum, bucket) => sum + bucket.count, 0), 300);
  for (let i = 1; i < data.buckets.length; i++) assert.equal(data.buckets[i].from, data.buckets[i - 1].through + 1);
});

test('seven-day buckets follow calendar days across daylight-saving changes', () => {
  // Isolate TZ: Windows may retain a changed timezone after deleting process.env.TZ.
  const source = `const { getInsights } = await import(${JSON.stringify(presentation)});
    const end = new Date(2026, 10, 4, 12);
    const rows = Array.from({ length: 7 }, (_, index) => { const applied = new Date(end); applied.setDate(applied.getDate() - index); return { id: String(index), companyName: 'Fixture', status: 'APPLIED', hasReply: false, appliedDate: applied.toISOString() }; });
    const data = getInsights(rows, '7', end.getTime());
    if (data.total !== 7 || !data.buckets.every(bucket => bucket.count === 1) || !data.buckets.some(bucket => bucket.through - bucket.from + 1 === 25 * 3600000)) throw new Error('DST buckets must cover all seven calendar days exactly once');`;
  const result = spawnSync(process.execPath, ['--input-type=module'], { input: source, encoding: 'utf8', windowsHide: true, env: { ...process.env, TZ: 'America/New_York' } });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
test('metric drill-downs retain the applied-date cohort, reply flag and status in the List', () => {
  const rows = [app('interview', { status: 'INTERVIEW', hasReply: true }), app('reply', { hasReply: true }), app('old-interview', { status: 'INTERVIEW', appliedDate: date(50) }), app('no-reply')];
  const insights = getInsights(rows, '7', now);
  const base = { search: '', priority: null, sort: 'newest', appliedFrom: insights.cohort.from, appliedThrough: insights.cohort.through };
  assert.equal(filterApplicationList(rows, { ...base, status: 'INTERVIEW' }).length, insights.interviews);
  assert.equal(filterApplicationList(rows, { ...base, status: 'ALL', repliedOnly: true }).length, insights.replies);
  assert.equal(filterApplicationList(rows, { ...base, status: 'ALL' }).length, insights.total);
});
test('next actions include older applications, use actual deadlines, deduplicate applications and show only the first three', () => {
  const rows = [app('old-interview', { status: 'INTERVIEW', appliedDate: date(100), stageDueDate: date(-2), hasReply: true }),
    app('overdue', { nextFollowUpDate: date(3), stageDueDate: date(4) }), app('today', { nextFollowUpDate: date(0) }),
    app('later-today', { nextFollowUpDate: date(0, 23) }), app('no-date', { appliedDate: date(90) }),
    app('offer', { status: 'OFFER', nextFollowUpDate: date(3) }), app('rejected', { status: 'REJECTED', nextFollowUpDate: date(3) }),
    app('reply', { hasReply: true, nextFollowUpDate: date(3) })];
  const result = getInsightsActions(rows, now);
  assert.deepEqual(result.actions.map(item => item.application.id), ['overdue', 'today', 'later-today']); assert.equal(result.total, 4); assert.equal(result.dueFollowUps, 2);
  assert.equal(actionTiming(date(0), now), 'Due today'); assert.equal(actionTiming(date(0, 23), now), 'Later today'); assert.equal(actionTiming(date(3), now), 'Overdue');
  assert.equal(getInsightsActions([rows[0]], now).actions[0].application.id, 'old-interview');
});
test('Insights loading, failure, cached and true-empty states never claim the pipeline is on schedule', () => {
  const base = { applications: [], range: 'all', onRangeChange() {}, onRefresh() {}, onOpenList() {}, onOpenApplication() {}, onNavigateToBoard() {}, onAddApplication() {} };
  const render = props => renderToStaticMarkup(createElement(AnalyticsView, { ...base, ...props }));
  const pending = render({ loading: true }); assert.match(pending, /Loading your insights/); assert.doesNotMatch(pending, /Your insights start|Reply rate|on schedule/);
  const failed = render({ error: true }); assert.match(failed, /Unable to load your workspace/); assert.doesNotMatch(failed, /Your insights start|Reply rate|on schedule/);
  assert.match(render({}), /Your insights start with an application/);
  const cached = render({ applications: [app('a')], readState: { source: 'cache', verifiedAt: null, failedRefresh: true } });
  assert.match(cached, /Showing saved browser data/); assert.match(cached, /Could not refresh Insights/); assert.doesNotMatch(cached, /Data checked|on schedule|Real-time/);
});
