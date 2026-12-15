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
const { InsightsCharts } = await import(charts);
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

test('Insights reminder totals exclude closed and completed tasks while retaining explicit post-reply check-ins', () => {
  const rows = ['OFFER', 'REJECTED', 'GHOSTED'].map(status => app(status, { status, nextFollowUpDate: '2020-01-01' }));
  rows.push(app('completed', { status: 'OA_TEST', assessmentSubmittedAt: '2020-01-01', nextFollowUpDate: '2020-01-02' }));
  assert.equal(getInsightsActions(rows, now).dueFollowUps, 0);
  rows.push(app('scheduled', { hasReply: true, lastInboundDate: '2020-01-01', nextFollowUpDate: '2020-01-02' }));
  assert.equal(getInsightsActions(rows, now).dueFollowUps, 1);
});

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
  const base = { applications: [], range: 'all', onRangeChange() {}, onRefresh() {}, onOpenList() {}, onNavigateToBoard() {}, onAddApplication() {} };
  const render = props => renderToStaticMarkup(createElement(AnalyticsView, { ...base, ...props }));
  const pending = render({ loading: true }); assert.match(pending, /Loading your insights/); assert.doesNotMatch(pending, /Your insights start|Reply rate|on schedule/);
  const failed = render({ error: true }); assert.match(failed, /Unable to load your workspace/); assert.doesNotMatch(failed, /Your insights start|Reply rate|on schedule/);
  assert.match(render({}), /Your insights start with an application/);
  const cached = render({ applications: [app('a')], readState: { source: 'cache', verifiedAt: null, failedRefresh: true } });
  assert.match(cached, /Showing saved browser data/); assert.match(cached, /Could not refresh Insights/); assert.doesNotMatch(cached, /Data checked|on schedule|Real-time/);
});

const elements = node => node === null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(elements) : [node, ...elements(node.props?.children)];

test('small bar heights stay proportional, numeric counts stay visible, and zero periods cannot be activated', () => {
  const rows = Array.from({ length: 1000 }, (_, index) => app('large-' + index, { appliedDate: date(6) }));
  rows.push(app('one', { appliedDate: date(5) }), app('two-a', { appliedDate: date(4) }), app('two-b', { appliedDate: date(4) }));
  const data = getInsights(rows, '7', now);
  const tree = InsightsCharts({ data, onOpenList() {} });
  const nodes = elements(tree);
  const heights = nodes.filter(node => node.props?.className === 'insights-bar').map(node => parseFloat(node.props.style.height));
  assert.equal(heights[0], 112);
  assert.equal(heights[1], .112);
  assert.equal(heights[2], .224);
  const buttons = nodes.filter(node => node.props?.className === 'insights-bar-button');
  assert.equal(buttons.length, 7);
  assert.equal(buttons[0].type, 'button');
  assert.equal(buttons[0].props.type, 'button');
  assert.equal(buttons[3].props.disabled, true);
  assert.equal(buttons[1].props.disabled, false);
  const html = renderToStaticMarkup(tree);
  assert.match(html, /<span>1<\/span>/);
  assert.match(html, /<span>2<\/span>/);
});

test('every bar drill-down returns exactly its applications, including midnight and current-time boundaries', () => {
  const start = new Date(now); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - 6);
  const rows = [app('start', { appliedDate: start.toISOString() }), app('previous', { appliedDate: new Date(start.getTime() - 1).toISOString() }),
    app('now', { appliedDate: new Date(now).toISOString() }), app('future', { appliedDate: new Date(now + 1).toISOString() }),
    app('old', { appliedDate: date(500) }), app('invalid', { appliedDate: 'bad' }), app('rejected', { appliedDate: date(3), status: 'REJECTED' })];
  for (const range of ['7', '30', 'all']) {
    const data = getInsights(rows, range, now);
    let total = 0;
    const tree = InsightsCharts({ data, onOpenList: (metric, cohort) => {
      assert.equal(metric, 'ALL');
      const bucket = data.buckets.find(item => item.from === cohort.from);
      assert.equal(cohort.through, bucket.through);
      const listed = filterApplicationList(rows, { search: '', priority: null, status: metric, sort: 'newest', appliedFrom: cohort.from, appliedThrough: cohort.through });
      assert.equal(listed.length, bucket.count);
      total += listed.length;
    } });
    const buttons = elements(tree).filter(node => node.props?.className === 'insights-bar-button');
    for (const button of buttons.filter(item => !item.props.disabled)) button.props.onClick();
    assert.equal(total, data.total);
  }
});

test('grouped bars show full date ranges and years; the unfinished period is visible without a tooltip', () => {
  const data = getInsights([app('old', { appliedDate: new Date(2024, 0, 2).toISOString() }), app('now')], 'all', now);
  const first = data.buckets[0];
  assert.match(first.label, /2024/);
  assert.ok(first.label.includes(' – '));
  assert.equal(data.buckets.at(-1).partialLabel, 'Through today');
  const html = renderToStaticMarkup(createElement(InsightsCharts, { data, onOpenList() {} }));
  assert.ok(html.includes(first.label));
  assert.match(html, /insights-bar-partial">Through today/);
  const week = getInsights([app('today', { appliedDate: new Date(now).toISOString() })], '7', now);
  assert.equal(week.buckets.at(-1).partialLabel, 'Today so far');
  assert.ok(week.buckets.slice(0, -1).every(bucket => bucket.partialLabel === null));
});

test('spring daylight-saving buckets retain the exact calendar boundaries used by List drill-downs', () => {
  const source = `const { getInsights } = await import(${JSON.stringify(presentation)});
    const end = new Date(2026, 2, 11, 12);
    const rows = Array.from({length:7},(_,index)=>{const date=new Date(end);date.setDate(date.getDate()-index);return {id:String(index),status:'APPLIED',hasReply:false,appliedDate:date.toISOString()};});
    const data=getInsights(rows,'7',end.getTime());
    if(data.total!==7 || !data.buckets.every(bucket=>bucket.count===1) || !data.buckets.some(bucket=>bucket.through-bucket.from+1===23*3600000)) throw new Error('Spring DST partition failed');`;
  const result = spawnSync(process.execPath, ['--input-type=module'], { input: source, encoding: 'utf8', windowsHide: true, env: { ...process.env, TZ: 'America/New_York' } });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
