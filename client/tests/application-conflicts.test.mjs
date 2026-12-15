import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replaceAll(from, to);
  return dataModule(ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React
  } }).outputText);
}
const datesUrl = moduleUrl('../src/features/applications/utils/applicationDates.ts');
const draftUrl = moduleUrl('../src/features/applications/components/applicationDraft.ts', [["from '../utils/applicationDates.js'", `from '${datesUrl}'`]]);
const fieldsUrl = moduleUrl('../src/features/applications/components/StageDateFields.tsx', [
  ["from 'react'", `from '${import.meta.resolve('react')}'`],
  ["from '../utils/applicationDates.js'", `from '${datesUrl}'`]
]);
const { draftFromApplication, reviewApplicationDraft } = await import(draftUrl);
const hooksUrl = dataModule(`import React from '${import.meta.resolve('react')}'; export default React;
  let values = [], index = 0;
  export const reset = () => { values = []; index = 0; };
  export const render = () => { index = 0; };
  export const useState = initial => {
    const key = index++;
    if (!(key in values)) values[key] = typeof initial === 'function' ? initial() : initial;
    return [values[key], value => { values[key] = value; }];
  };
  export const useRef = initial => { const [ref] = useState(() => ({ current: initial })); return ref; };`);
const hooks = await import(hooksUrl);
const apiUrl = dataModule(`export class ApplicationConflictError extends Error {
  constructor(currentApplication) { super('This application changed while you were editing it.'); this.currentApplication = currentApplication; }
}
export const writes = []; let latest;
export const conflictWith = value => { latest = value; writes.length = 0; };
export const applicationsApi = { update: async (id, data) => {
  writes.push({ id, data }); if (writes.length === 1) throw new ApplicationConflictError(latest); return latest;
} };`);
const api = await import(apiUrl);
const { ApplicationModal } = await import(moduleUrl('../src/features/applications/components/ApplicationModal.tsx', [
  ["from 'react'", `from '${hooksUrl}'`],
  ["from '../api/applicationsApi.js'", `from '${apiUrl}'`],
  ["from './applicationDraft.js'", `from '${draftUrl}'`],
  ["from './StageDateFields.js'", `from '${fieldsUrl}'`],
  ["from '../utils/applicationDates.js'", `from '${datesUrl}'`],
  ["from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`],
  ["from '../../../components/ui/CompanyLogo.js'", `from '${dataModule('export const CompanyLogo = () => null;')}'`],
  ["from '../../../hooks/useDialogFocus.js'", `from '${dataModule('export const useModalScrollLock = () => {};')}'`]
]));
function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return node && typeof node === 'object' ? [node, ...nodes(node.props?.children)] : [];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join('');
  return node && typeof node === 'object' ? text(node.props?.children) : String(node ?? '');
}
const original = { id: 'a', companyName: 'Acme', roleTitle: 'Engineer', version: 1, status: 'INTERVIEW', priority: 'MEDIUM',
  notes: 'Original', stageDueDate: '2026-12-15T09:30:00.000Z', timeline: [] };
const latest = { ...original, version: 2, status: 'OFFER', priority: 'HIGH', stageDueDate: null };

test('reviewing a notes-only draft keeps the latest stage, priority and precise appointment timestamp', () => {
  const draft = { ...draftFromApplication(original), notes: 'My unsaved notes' };
  const reviewed = reviewApplicationDraft(original, latest, draft);
  assert.equal(reviewed.notes, 'My unsaved notes');
  assert.equal(reviewed.status, 'OFFER');
  assert.equal(reviewed.priority, 'HIGH');
  assert.equal(reviewed.deadlineEdited, false);
  const sameStage = { ...original, version: 2, stageDueDate: '2026-12-15T15:45:00.000Z' };
  assert.equal(reviewApplicationDraft(original, sameStage, draft).deadlineEdited, false);
  assert.equal(sameStage.stageDueDate, '2026-12-15T15:45:00.000Z');
});

test('an edited deadline stays attached to its intended stage during explicit review', () => {
  const draft = { ...draftFromApplication(original), stageDueDate: '2026-12-16', deadlineEdited: true };
  const reviewed = reviewApplicationDraft(original, latest, draft);
  assert.equal(reviewed.status, 'INTERVIEW');
  assert.equal(reviewed.stageDueDate, '2026-12-16');
  assert.equal(reviewed.deadlineEdited, true);
});

test('the editor retains unsaved notes, blocks blind retries and saves only after conflict review', async () => {
  hooks.reset(); api.conflictWith(latest);
  let closed = 0;
  const element = ApplicationModal({ application: original, isOpen: true, onClose: () => closed++, onUpdateSuccess: () => {} });
  const render = () => { hooks.render(); return nodes(element.type(element.props)); };
  let tree = render();
  tree.find(node => node.type === 'textarea').props.onChange({ target: { value: 'My unsaved notes' } });
  tree = render();
  await tree.find(node => node.type === 'button' && text(node).includes('Save Changes')).props.onClick();
  tree = render();
  assert.equal(tree.find(node => node.type === 'textarea').props.value, 'My unsaved notes');
  assert.equal(closed, 0);
  assert.ok(tree.find(node => node.props?.role === 'alert'));
  assert.equal(tree.find(node => node.type === 'button' && text(node).includes('Save Changes')).props.disabled, true);
  tree.find(node => node.type === 'button' && text(node) === 'Review my edits').props.onClick();
  tree = render();
  await tree.find(node => node.type === 'button' && text(node).includes('Save Changes')).props.onClick();
  assert.equal(api.writes[0].data.expectedVersion, 1);
  assert.equal(api.writes[1].data.expectedVersion, 2);
  assert.equal(api.writes[1].data.notes, 'My unsaved notes');
  assert.equal(api.writes[1].data.status, undefined, 'notes must not revert the new Offer stage');
  assert.equal(api.writes[1].data.stageDueDate, undefined, 'unrelated edits must not replace precise timestamps');
  assert.equal(closed, 1);
});

test('loading latest values explicitly replaces the draft; unavailable cards keep edits visible', async () => {
  for (const fresh of [latest, null]) {
    hooks.reset(); api.conflictWith(fresh);
    const element = ApplicationModal({ application: original, isOpen: true, onClose: () => {}, onUpdateSuccess: () => {} });
    const render = () => { hooks.render(); return nodes(element.type(element.props)); };
    let tree = render();
    tree.find(node => node.type === 'textarea').props.onChange({ target: { value: 'Keep until chosen' } });
    tree = render();
    await tree.find(node => node.type === 'button' && text(node).includes('Save Changes')).props.onClick();
    tree = render();
    if (fresh) {
      tree.find(node => node.type === 'button' && text(node) === 'Load latest values').props.onClick();
      assert.equal(render().find(node => node.type === 'textarea').props.value, latest.notes);
    } else {
      assert.equal(tree.find(node => node.type === 'textarea').props.value, 'Keep until chosen');
      assert.equal(tree.find(node => node.type === 'button' && text(node).includes('Save Changes')).props.disabled, true);
    }
  }
});

test('editing an interview saves its chosen local time and incomplete appointments keep the draft open', async t => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'Asia/Kolkata';
  t.after(() => { if (previousZone === undefined) Reflect.deleteProperty(process.env, 'TZ'); else process.env.TZ = previousZone; });
  for (const time of ['15:00', '']) {
    hooks.reset(); api.conflictWith(latest);
    let closed = 0;
    const element = ApplicationModal({ application: original, isOpen: true, onClose: () => closed++, onUpdateSuccess: () => {} });
    const render = () => { hooks.render(); return nodes(element.type(element.props)); };
    let tree = render();
    const fields = tree.find(node => typeof node.type === 'function' && node.type.name === 'StageDateFields');
    fields.props.onChange({ date: '2026-12-16', time, selectedInstant: '' });
    tree = render();
    await tree.find(node => node.type === 'button' && text(node).includes('Save Changes')).props.onClick();
    if (time) assert.equal(api.writes[0].data.stageDueDate, '2026-12-16T09:30:00.000Z');
    else {
      assert.equal(api.writes.length, 0);
      assert.match(text(render()), /Choose an interview time/);
    }
    assert.equal(closed, 0);
  }
});

test('reopening a closed card offers an optional recruiter date and keeps reminders off when blank', async () => {
  for (const date of ['2099-01-10', '']) {
    hooks.reset(); api.conflictWith(latest);
    const closed = { ...original, status: 'GHOSTED', stageDueDate: null };
    const element = ApplicationModal({ application: closed, initialStatus: 'APPLIED', isOpen: true, onClose: () => {}, onUpdateSuccess: () => {} });
    const render = () => { hooks.render(); return nodes(element.type(element.props)); };
    let tree = render();
    const input = tree.find(node => node.props?.id === 'reopen-follow-up');
    assert.ok(input);
    assert.match(text(tree), /Leave blank to reopen with recruiter reminders off/);
    input.props.onChange({ target: { value: date } });
    tree = render();
    await tree.find(node => node.type === 'button' && text(node).includes('Save Changes')).props.onClick();
    assert.equal(api.writes[0].data.status, 'APPLIED');
    const deadline = api.writes[0].data.nextFollowUpDate;
    if (date) {
      const value = new Date(deadline);
      assert.equal(value.getFullYear(), 2099); assert.equal(value.getDate(), 10); assert.equal(value.getHours(), 23);
    } else assert.equal(deadline, null);
  }
});

test('application details retain the primary link and expose each additional Gmail conversation once', () => {
  hooks.reset();
  const application = { ...original, gmailThreadId: 'primary', emailThreads: [
    { threadId: 'primary', createdAt: '2026-12-01T00:00:00Z' }, { threadId: 'assessment', createdAt: '2026-12-02T00:00:00Z' }
  ] };
  const element = ApplicationModal({ application, isOpen: true, onClose: () => {}, onUpdateSuccess: () => {} });
  hooks.render();
  const links = nodes(element.type(element.props)).filter(node => node.type === 'a' && node.props.href.includes('mail.google.com'));
  assert.equal(links.length, 2);
  assert.equal(links[0].props.href, 'https://mail.google.com/mail/u/0/#all/primary');
  assert.equal(text(links[0]), 'Primary conversation');
  assert.equal(links[1].props.href, 'https://mail.google.com/mail/u/0/#all/assessment');
});

test('date corrections are sent explicitly while notes-only saves preserve the original timestamp', async () => {
  for (const correction of ['2020-11-01', null]) {
    hooks.reset(); api.conflictWith(latest);
    const application = { ...original, appliedDate: '2020-11-20T04:30:12.345Z' };
    const element = ApplicationModal({ application, isOpen: true, onClose: () => {}, onUpdateSuccess: () => {} });
    const render = () => { hooks.render(); return nodes(element.type(element.props)); };
    let tree = render();
    if (correction) tree.find(node => node.props?.id === 'application-original-applied-on').props.onChange({ target: { value: correction } });
    else tree.find(node => node.type === 'textarea').props.onChange({ target: { value: 'Only notes changed' } });
    tree = render();
    await tree.find(node => node.type === 'button' && text(node).includes('Save Changes')).props.onClick();
    if (correction) {
      const instant = new Date(api.writes[0].data.appliedDate);
      assert.equal(instant.getFullYear(), 2020); assert.equal(instant.getDate(), 1);
    } else assert.equal(api.writes[0].data.appliedDate, undefined);
  }
});
