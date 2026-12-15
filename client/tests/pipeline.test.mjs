import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  return dataModule(ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React
  } }).outputText);
}
const presentationUrl = moduleUrl('../src/features/kanban/pipelinePresentation.ts');
const { sortPipelineApplications, PIPELINE_STAGES } = await import(presentationUrl);
const react = import.meta.resolve('react');
const hooks = dataModule(`export * from '${react}'; export { default } from '${react}';
  let stage = 'ALL'; export const resetStage = () => { stage = 'ALL'; };
  export const useState = initial => typeof initial === 'string' ? [stage, next => { stage = next; }] : [initial, () => {}];`);
const { resetStage } = await import(hooks);
const imports = [["from 'react'", `from '${hooks}'`], ["from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`]];
const { KanbanBoard } = await import(moduleUrl('../src/features/kanban/components/KanbanBoard.tsx', [
  ...imports, ["from '../pipelinePresentation.js'", `from '${presentationUrl}'`],
  ["from './KanbanColumn.js'", `from '${dataModule('export const KanbanColumn = () => null;')}'`]
]));
const { KanbanCard } = await import(moduleUrl('../src/features/kanban/components/KanbanCard.tsx', [
  ...imports, ["from '../pipelinePresentation.js'", `from '${presentationUrl}'`],
  ["from './CalendarPickerModal.js'", `from '${dataModule('export const CalendarPickerModal = () => null;')}'`],
  ["from '../../../components/ui/CompanyLogo.js'", `from '${dataModule('export const CompanyLogo = () => null;')}'`]
]));
const { PipelineToolbar } = await import(moduleUrl('../src/features/kanban/components/PipelineToolbar.tsx', imports));
function elements(node) {
  if (node === null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}
function text(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(text).join('');
  return typeof node === 'object' ? text(node.props?.children) : String(node);
}
const application = (id, changes = {}) => ({ id, companyName: id, roleTitle: 'Engineer', status: 'APPLIED', priority: 'MEDIUM',
  appliedDate: '2026-11-01T00:00:00Z', followUpCount: 0, hasReply: false, ...changes });

test('pipeline sorting handles missing dates and deadlines without mutating the loaded applications', () => {
  const apps = [application('Zulu', { appliedDate: '2026-11-20', stageDueDate: '2026-12-02' }),
    application('alpha', { appliedDate: '2026-11-10', stageDueDate: '2026-12-01' }),
    application('beta', { appliedDate: 'invalid', stageDueDate: 'invalid' })];
  const ids = sort => sortPipelineApplications(apps, sort).map(app => app.id);
  assert.deepEqual(ids('newest'), ['Zulu', 'alpha', 'beta']);
  assert.deepEqual(ids('oldest'), ['alpha', 'Zulu', 'beta']);
  assert.deepEqual(ids('company'), ['alpha', 'beta', 'Zulu']);
  assert.deepEqual(ids('deadline'), ['alpha', 'Zulu', 'beta']);
  assert.deepEqual(apps.map(app => app.id), ['Zulu', 'alpha', 'beta']);
});

test('closed cards suppress obsolete deadlines and follow-up warnings', () => {
  for (const status of ['OFFER', 'REJECTED', 'GHOSTED']) {
    const tree = KanbanCard({ application: application('Closed', { status, nextFollowUpDate: '2020-01-01', stageDueDate: '2020-01-02' }), onClick() {}, onDragStart() {} });
    assert.equal(elements(tree).some(node => node.props?.['data-overdue']), false);
    assert.doesNotMatch(text(tree), /Follow-up due|Add to calendar|Overdue/);
  }
});

test('assessment completion uses a compact action outside metadata and shows status after submission', () => {
  const app = application('Acme', { status: 'OA_TEST', companyDomain: 'acme.com', notes: 'Source: Careers Page', stageDueDate: '2026-12-15' });
  let selected = null;
  const props = { onClick() {}, onAssessmentSubmission(value) { selected = value; } };
  const pending = KanbanCard({ ...props, application: app });
  const meta = elements(pending).find(node => node.props?.className === 'pipeline-card-meta');
  assert.equal(elements(meta).some(node => text(node) === 'Mark submitted'), false);
  const action = elements(pending).find(node => node.type === 'button' && text(node) === 'Mark submitted');
  assert.equal(action.props.className, 'application-progress-action');
  action.props.onClick({ stopPropagation() {} });
  assert.equal(selected.id, app.id);
  const submitted = KanbanCard({ ...props, application: { ...app, assessmentSubmittedAt: '2026-12-12' } });
  assert.match(text(submitted), /Submitted · Waiting for feedback/);
  assert.doesNotMatch(text(submitted), /Undo submission|Mark submitted/);
});

test('mobile stage selection leaves every desktop stage available and sorts each column', () => {
  resetStage();
  const apps = [application('new', { appliedDate: '2026-11-20' }), application('old'), application('ghosted', { status: 'GHOSTED' })];
  const props = { applications: apps, onCardClick() {}, onStatusChange() {}, sortBy: 'oldest' };
  const first = KanbanBoard(props);
  const firstColumns = elements(first).filter(node => node.props?.accentColor);
  assert.equal(firstColumns.length, PIPELINE_STAGES.length);
  assert.deepEqual(firstColumns.find(node => node.props.id === 'APPLIED').props.applications.map(app => app.id), ['old', 'new']);
  assert.equal(firstColumns.find(node => node.props.id === 'GHOSTED').props.mobileHidden, false);
  const stage = elements(first).find(node => node.type === 'button' && text(node).startsWith('Interview'));
  stage.props.onClick();
  const second = KanbanBoard(props);
  const secondColumns = elements(second).filter(node => node.props?.accentColor);
  assert.equal(secondColumns.length, PIPELINE_STAGES.length);
  assert.deepEqual(secondColumns.filter(node => !node.props.mobileHidden).map(node => node.props.id), ['INTERVIEW']);
  assert.equal(elements(second).find(node => node.type === 'button' && text(node).startsWith('Interview')).props['aria-pressed'], true);
  resetStage();
});

test('empty pipeline distinguishes first use from filters and offers the matching action', () => {
  let additions = 0; let clears = 0;
  const props = { applications: [], onCardClick() {}, onStatusChange() {}, onAddApplication: () => additions++, onClearFilters: () => clears++ };
  const empty = KanbanBoard(props);
  assert.ok(text(empty).includes('Your next opportunity starts here'));
  elements(empty).find(node => node.type === 'button' && text(node).includes('Add application')).props.onClick();
  const filtered = KanbanBoard({ ...props, hasFilters: true });
  assert.ok(text(filtered).includes('No matching applications'));
  elements(filtered).find(node => node.type === 'button' && text(node) === 'Clear filters').props.onClick();
  assert.deepEqual([additions, clears], [1, 1]);
});

test('a stage owned by the parent survives remounting the mobile board and accepts stage changes', () => {
  let selected = 'INTERVIEW';
  const props = { applications: [application('one', { status: 'INTERVIEW' })], onCardClick() {}, onStatusChange() {}, onMobileStageChange: value => { selected = value; } };
  const render = () => KanbanBoard({ ...props, mobileStage: selected });
  resetStage();
  assert.deepEqual(elements(render()).filter(node => node.props?.accentColor && !node.props.mobileHidden).map(node => node.props.id), ['INTERVIEW']);
  resetStage(); // A newly mounted board starts with fresh local hook state.
  const returned = render();
  assert.equal(elements(returned).find(node => node.type === 'button' && text(node).startsWith('Interview')).props['aria-pressed'], true);
  elements(returned).find(node => node.type === 'button' && text(node).startsWith('Applied')).props.onClick();
  assert.equal(selected, 'APPLIED');
  assert.deepEqual(elements(render()).filter(node => node.props?.accentColor && !node.props.mobileHidden).map(node => node.props.id), ['APPLIED']);
  resetStage();
});

test('card menu moves stages and archives only the selected application; keyboard opens details', () => {
  const moves = []; const archives = []; const opened = [];
  const app = application('owner-application');
  const tree = KanbanCard({ application: app, onClick: value => opened.push(value.id), onDragStart() {},
    onStatusChange: (id, stage) => moves.push([id, stage]), onArchive: id => archives.push(id) });
  const select = elements(tree).find(node => node.type === 'select');
  for (const value of ['INTERVIEW', 'INTERVIEW_INVALID', 'APPLIED']) select.props.onChange({ target: { value }, currentTarget: { closest: () => null } });
  assert.deepEqual(moves, [['owner-application', 'INTERVIEW']]);
  elements(tree).find(node => node.type === 'button' && text(node).includes('Archive application')).props.onClick({ currentTarget: { closest: () => null } });
  assert.deepEqual(archives, ['owner-application']);
  const target = {};
  tree.props.onKeyDown({ target, currentTarget: target, key: 'Enter', preventDefault() {} });
  tree.props.onKeyDown({ target: {}, currentTarget: target, key: 'Enter', preventDefault() {} });
  assert.deepEqual(opened, ['owner-application']);
  let stopped = false;
  elements(tree).find(node => node.type === 'details').props.onClick({ stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);
});

test('pipeline controls send search, priority and valid sort selections and clear active filters', () => {
  const searches = []; const priorities = []; const sorts = [];
  const tree = PipelineToolbar({ count: 1, total: 3, search: 'Engineer', priority: 'HIGH', sort: 'newest',
    onSearch: value => searches.push(value), onPriority: value => priorities.push(value), onSort: value => sorts.push(value), onAdd() {} });
  elements(tree).find(node => node.type === 'input').props.onChange({ target: { value: 'Designer' } });
  const selects = elements(tree).filter(node => node.type === 'select');
  selects[0].props.onChange({ target: { value: '' } });
  for (const value of ['deadline', 'unsupported']) selects[1].props.onChange({ target: { value } });
  elements(tree).find(node => node.type === 'button' && text(node) === 'Clear all').props.onClick();
  assert.deepEqual(searches, ['Designer', '']);
  assert.deepEqual(priorities, [null, null]);
  assert.deepEqual(sorts, ['deadline']);
});
