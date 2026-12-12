import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
let version = 0;
const application = { id: 'cold-mail', companyName: 'Acme', roleTitle: 'SDE', status: 'INTERVIEW', appliedDate: '2025-10-01T00:00:00Z' };
const suggestion = { ...application, kind: 'application', reason: 'company-role', fromGmail: true };
const job = { id: 'saved', companyName: 'Acme Pvt Ltd', roleTitle: 'Software Engineer', appliedAt: null, matches: [suggestion] };

function nodes(node) {
  return !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
}
function text(node) {
  return node == null || typeof node === 'boolean' ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node === 'object' ? text(node.props?.children) : String(node);
}
function button(tree, label) {
  const found = nodes(tree).find(node => node.type === 'button' && text(node) === label);
  assert.ok(found, `Missing button: ${label}`); return found;
}

async function setup(t, options = {}) {
  const h = { values: [], index: 0, effects: [], pendingEffects: [], effectIndex: 0, saved: [{ ...job }], apps: [application],
    calls: [], applied: 0, current: true, readSource: 'server', ...options };
  globalThis.__savedLinkHarness = h;
  t.after(() => { for (const effect of h.effects) effect?.cleanup?.(); delete globalThis.__savedLinkHarness; });
  const react = import.meta.resolve('react');
  const hooks = dataModule(`export * from '${react}'; export {default} from '${react}';
    export function useState(initial) { const h=globalThis.__savedLinkHarness; const i=h.index++;
      if(!(i in h.values)) h.values[i]=typeof initial==='function'?initial():initial;
      return [h.values[i],value=>{h.values[i]=typeof value==='function'?value(h.values[i]):value}]; }
    export function useEffect(run,deps) { const h=globalThis.__savedLinkHarness; const i=h.effectIndex++; const previous=h.effects[i];
      if(!previous || deps.some((value,j)=>value!==previous.deps[j])) { previous?.cleanup?.(); const effect={deps,run}; h.effects[i]=effect; h.pendingEffects.push(effect); } }
  `);
  const cache = dataModule('export const savedJobsCache={capture:()=>({session:{userId:"owner"}}),sameSession:()=>globalThis.__savedLinkHarness.current};');
  const api = dataModule(`export class SavedJobsApiError extends Error { constructor(message,status,matches=[]) { super(message);this.status=status;this.matches=matches; } }
    export const savedJobsApi={list:async()=>{const h=globalThis.__savedLinkHarness;if(h.loadError)throw new Error(h.loadError);await h.pendingCheck;return h.saved;},
      link:async(id,applicationId)=>{const h=globalThis.__savedLinkHarness;h.calls.push({action:'link',id,applicationId});
        if(h.linkError)throw new SavedJobsApiError(h.linkError,404);},
      apply:async(id,date,separate)=>{const h=globalThis.__savedLinkHarness;h.calls.push({action:'apply',id,date,separate});
        if(h.conflict)throw new SavedJobsApiError('An application appeared during sync.',409,h.conflict);} };`);
  const pipeline = dataModule(`export const applicationsApi={list:async()=>({applications:globalThis.__savedLinkHarness.apps}),getListReadState:()=>({source:globalThis.__savedLinkHarness.readSource})};`);
  const source = readFileSync(new URL('../src/features/saved-jobs/SavedJobsPage.tsx', import.meta.url), 'utf8')
    .split('export function SavedJobsPage(')[0]
    .replace("from 'react'", `from '${hooks}'`)
    .replace("from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`)
    .replace("from '../../hooks/useDialogFocus.js'", `from '${dataModule('export const useDialogFocus=()=>({current:null});')}'`)
    .replace("from './savedJobsApi.js'", `from '${api}'`)
    .replace("from './savedJobsCache.js'", `from '${cache}'`)
    .replace("from '../applications/api/applicationsApi.js'", `from '${pipeline}'`)
    + `\nexport {ApplySavedJob}; // fixture ${version++}`;
  const { ApplySavedJob } = await import(dataModule(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React }
  }).outputText));
  const props = { job: options.selectedJob ?? job, onClose: () => {}, onApplied: () => { h.applied++; }, onOpenMatch: () => {} };
  const render = () => { h.index = 0; h.effectIndex = 0; return ApplySavedJob(props); };
  const settle = async () => {
    for (const effect of h.pendingEffects.splice(0)) effect.cleanup = effect.run();
    for (let i = 0; i < 15; i++) await Promise.resolve();
    return render();
  };
  return { h, render, settle };
}

test('opening the popup checks first; linking uses the imported application and never creates another', async t => {
  const { h, render, settle } = await setup(t);
  let tree = render();
  assert.match(text(tree), /Checking existing applications/);
  assert.equal(button(tree, 'Create a separate application').props.disabled, true);
  assert.deepEqual(h.calls, []);
  tree = await settle();
  assert.match(text(tree), /2025/); assert.match(text(tree), /INTERVIEW/);
  assert.equal(button(tree, 'Create a separate application').props.disabled, true);
  await button(tree, 'Link this application').props.onClick(); await settle();
  assert.deepEqual(h.calls, [{ action: 'link', id: 'saved', applicationId: 'cold-mail' }]);
  assert.equal(h.applied, 1);
});

test('search finds an application outside the suggestions, and linking needs no replacement date', async t => {
  const extra = { ...application, id: 'unsuggested', companyName: 'Different spelling', roleTitle: 'Platform Developer' };
  const { h, render, settle } = await setup(t, { saved: [{ ...job, matches: [] }], apps: [application, extra] });
  render(); let tree = await settle();
  button(tree, 'Search existing applications').props.onClick(); tree = render();
  nodes(tree).find(node => node.type === 'input' && node.props.type === 'search').props.onChange({ target: { value: 'platform' } });
  tree = render();
  nodes(tree).find(node => node.type === 'input' && node.props.type === 'date').props.onChange({ target: { value: '' } });
  tree = render();
  assert.match(text(tree), /Platform Developer/);
  await button(tree, 'Link this application').props.onClick(); await settle();
  assert.deepEqual(h.calls, [{ action: 'link', id: 'saved', applicationId: 'unsuggested' }]);
});

test('creating separately requires explicit confirmation and sends the selected date', async t => {
  const { h, render, settle } = await setup(t); render(); let tree = await settle();
  await nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await settle();
  assert.equal(h.calls.length, 0);
  tree = render();
  nodes(tree).find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  nodes(tree).find(node => node.type === 'input' && node.props.type === 'date').props.onChange({ target: { value: '2026-12-01' } });
  tree = render(); assert.equal(button(tree, 'Create a separate application').props.disabled, false);
  await nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await settle();
  assert.deepEqual(h.calls, [{ action: 'apply', id: 'saved', date: '2026-12-01', separate: true }]);
});

test('no matches permits normal creation, while search can find applications beyond the first ten', async t => {
  const apps = Array.from({ length: 12 }, (_, index) => ({ ...application, id: `app-${index}`, companyName: `Company ${index}` }));
  const { h, render, settle } = await setup(t, { saved: [{ ...job, matches: [] }], apps });
  render(); let tree = await settle();
  assert.equal(button(tree, 'Add to Applied').props.disabled, false);
  button(tree, 'Search existing applications').props.onClick(); tree = render();
  assert.match(text(tree), /Showing 10 of 12/);
  nodes(tree).find(node => node.type === 'input' && node.props.type === 'search').props.onChange({ target: { value: 'Company 11' } });
  tree = render();
  assert.match(text(tree), /Company 11/);
  await nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await settle();
  assert.equal(h.calls[0].action, 'apply'); assert.equal(h.calls[0].separate, false);
});

test('a failed check or offline cache cannot silently become a successful no-match result', async t => {
  const { h, render, settle } = await setup(t, { loadError: 'Check failed' }); render(); let tree = await settle();
  assert.match(text(tree), /Check failed/);
  assert.equal(button(tree, 'Create a separate application').props.disabled, true);
  h.loadError = null; h.readSource = 'cache';
  button(tree, 'Retry check').props.onClick(); render(); tree = await settle();
  assert.match(text(tree), /could not be checked/); assert.equal(h.calls.length, 0);
  h.readSource = 'server'; button(tree, 'Retry check').props.onClick(); render(); tree = await settle();
  assert.equal(button(tree, 'Link this application').props.disabled, false);
});

test('a newly synced application blocks creation and asks for a new decision', async t => {
  const { h, render, settle } = await setup(t, { saved: [{ ...job, matches: [] }], conflict: [suggestion] });
  render(); let tree = await settle();
  await nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); tree = await settle();
  assert.match(text(tree), /appeared during sync/);
  assert.equal(button(tree, 'Create a separate application').props.disabled, true);
  assert.equal(button(tree, 'Link this application').props.disabled, false);
  assert.equal(h.applied, 0);
});

test('failed links retain the decision and late checks cannot update another account', async t => {
  const { h, render, settle } = await setup(t, { linkError: 'Application not found.' });
  render(); let tree = await settle();
  await button(tree, 'Link this application').props.onClick(); tree = await settle();
  assert.match(text(tree), /Application not found/); assert.equal(h.applied, 0);
  assert.equal(button(tree, 'Link this application').props.disabled, false);
  h.pendingCheck = new Promise(resolve => { h.finish = resolve; });
  h.readSource = 'cache';
  // Start a fresh popup check, then change account before its response arrives.
  h.effects[0].deps = [];
  render(); await settle(); h.current = false; h.finish(); await settle();
  assert.equal(h.applied, 0); assert.equal(h.calls.length, 1);
});

test('an unavailable saved-job link can be repaired without creating another application', async t => {
  const selectedJob = { ...job, appliedAt: '2025-09-01T00:00:00Z', applicationId: 'archived', applicationUnavailable: true };
  const { h, render, settle } = await setup(t, { selectedJob, saved: [selectedJob] });
  render();
  const tree = await settle();
  assert.match(text(tree), /Relink application/);
  assert.equal(nodes(tree).some(node => node.type === 'button' && node.props.type === 'submit'), false);
  await nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(h.calls, []);
  button(tree, 'Link this application').props.onClick();
  await settle();
  assert.deepEqual(h.calls, [{ action: 'link', id: 'saved', applicationId: 'cold-mail' }]);
  assert.equal(h.applied, 1);
});
