import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

let version = 0;
function dataModule(source) { return `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`; }
async function setup(t) {
  const harness = { current: { userId: 'a', token: 'token-a', generation: 0, revision: 0 }, changes: 0 };
  globalThis.__gmailReviewHarness = harness;
  t.after(() => { delete globalThis.__gmailReviewHarness; });
  const cache = dataModule(`export const applicationsCache = {
    getSession: () => globalThis.__gmailReviewHarness.current && ({...globalThis.__gmailReviewHarness.current}),
    isSameSession: value => { const current=globalThis.__gmailReviewHarness.current; return !!current && current.token===value.token; },
    isCurrent: value => { const current=globalThis.__gmailReviewHarness.current; return !!current && current.token===value.token && current.revision===value.revision; },
    markChanged: () => { globalThis.__gmailReviewHarness.changes++; globalThis.__gmailReviewHarness.current.revision++; }
  };`);
  const config = dataModule('export const API_ENDPOINTS = {APPLICATIONS:"https://api.example.test/applications"};');
  const source = readFileSync(new URL('../src/features/applications/sync/gmailReviewApi.ts', import.meta.url), 'utf8')
    .replace("from '../../../config/api.config.js'", `from '${config}'`).replace("from '../cache/applicationsCache.js'", `from '${cache}'`) + `\n// instance ${version++}`;
  const { gmailReviewApi } = await import(dataModule(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } }).outputText));
  t.after(() => gmailReviewApi.clearCache());
  return { api: gmailReviewApi, harness };
}
const page = { total: 1, offset: 0, hasMore: false, items: [{ id: 'email-1', subject: 'Agoda application outcome', from: 'careers@agoda.test', snippet: 'We will not be moving forward.', receivedAt: '2026-11-20T00:00:00Z', expiresAt: '2027-02-20T00:00:00Z', detectedStage: 'REJECTED', companyName: 'Agoda', roleTitle: 'Intern', suggestedApplicationId: null, error: null }] };
const ok = data => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });

test('review previews coalesce, expire after five minutes and never survive clearing browser cache or signing out', async t => {
  const { api, harness } = await setup(t); let calls = 0, now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () => { calls++; return ok(page); });
  const first = api.list(), duplicate = api.list(); assert.equal(first, duplicate); await first;
  await api.list(); assert.equal(calls, 1);
  now += 300001; await api.list(); assert.equal(calls, 2);
  api.clearCache(); await api.list(); assert.equal(calls, 3);
  harness.current = null; assert.throws(() => api.list(), /Sign in/);
});

test('an old account preview cannot populate another account cache', async t => {
  const { api, harness } = await setup(t); let finish;
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { finish = resolve; }));
  const old = api.list(); harness.current = { userId: 'b', token: 'token-b', generation: 1, revision: 0 };
  finish(ok(page)); await assert.rejects(old, /account or applications changed/);
  t.mock.method(globalThis, 'fetch', async () => ok({ ...page, items: [], total: 0 }));
  assert.equal((await api.list()).total, 0);
});

test('review mutations invalidate preview and application caches; failures and late foreign responses do not', async t => {
  const { api, harness } = await setup(t); let sent;
  t.mock.method(globalThis, 'fetch', async (_url, options) => { sent = JSON.parse(options.body); return ok({ resolved: true, applicationId: 'app', stageApplied: true, message: 'Updated' }); });
  await api.resolve('email-1', { action: 'link', applicationId: 'app' });
  assert.deepEqual(sent, { action: 'link', applicationId: 'app' }); assert.equal(harness.changes, 1);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ success: false, error: 'Sync is running' }), { status: 409 }));
  await assert.rejects(api.resolve('email-1', { action: 'ignore' }), /Sync is running/); assert.equal(harness.changes, 1);
  let finish; t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { finish = resolve; }));
  const old = api.resolve('email-1', { action: 'ignore' }); harness.current = { userId: 'b', token: 'token-b', generation: 1, revision: 0 };
  finish(ok({ resolved: true, applicationId: null, stageApplied: false, message: 'Ignored' }));
  await assert.rejects(old, /account changed/); assert.equal(harness.changes, 1);
});

test('malformed review pages and failed HTTP requests never become successful empty states', async t => {
  const { api } = await setup(t);
  t.mock.method(globalThis, 'fetch', async () => ok({ ...page, items: [{ id: 'bad' }] }));
  await assert.rejects(api.list(), /invalid review page/);
  t.mock.method(globalThis, 'fetch', async () => new Response('Unavailable', { status: 503 }));
  await assert.rejects(api.list(), /unavailable/);
});

async function renderFixture(t) {
  const state = { values: [], index: 0 }; globalThis.__reviewRender = state; t.after(() => { delete globalThis.__reviewRender; });
  const react = import.meta.resolve('react');
  const hooks = dataModule(`export * from '${react}'; export {default} from '${react}'; export const useEffect=()=>{}; export const useCallback=value=>value; export const useRef=value=>({current:value});
    export function useState(initial) { const h=globalThis.__reviewRender; const i=h.index++; if(h.values[i]===undefined) h.values[i]=initial; return [h.values[i],value=>{h.values[i]=typeof value==='function'?value(h.values[i]):value}]; }`);
  const api = dataModule('export const GMAIL_REVIEW_STAGES=["APPLIED","OA_TEST","INTERVIEW","OFFER","REJECTED"]; export const isGmailConfirmedStage=value=>GMAIL_REVIEW_STAGES.includes(value); export const gmailReviewApi={list:async()=>({items:[],total:0,offset:0,hasMore:false}),resolve:async()=>({message:"Resolved"})};');
  const source = readFileSync(new URL('../src/features/applications/components/GmailReviewPanel.tsx', import.meta.url), 'utf8')
    .replace("from 'react'", `from '${hooks}'`).replace("from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`)
    .replace("from '../../../hooks/useDialogFocus.js'", `from '${dataModule('export const useDialogFocus=()=>({current:null});')}'`)
    .replace("from '../sync/gmailReviewApi.js'", `from '${api}'`) + '\nexport { EmailReview };';
  const components = await import(dataModule(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React } }).outputText));
  return { state, ...components };
}
function elements(node) { return !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(elements) : [node, ...elements(node.props?.children)]; }
function text(node) { return node === null || node === undefined || typeof node === 'boolean' ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node === 'object' ? text(node.props?.children) : String(node); }

test('review requires an explicit application date and sends the confirmed action; unavailable email still permits Ignore', async t => {
  const { EmailReview, state } = await renderFixture(t); const actions = [];
  const props = { item: page.items[0], applications: [], disabled: false, onAction: async (id, action) => { actions.push({ id, action }); } };
  const render = () => { state.index = 0; return EmailReview(props); };
  let tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Create application').props.onClick();
  tree = render(); const date = elements(tree).find(node => node.type === 'input' && node.props.type === 'date');
  assert.equal(date.props.value, ''); assert.equal(date.props.max, page.items[0].receivedAt.slice(0, 10));
  assert.equal(elements(tree).find(node => node.type === 'button' && text(node) === 'Confirm application').props.disabled, true);
  date.props.onChange({ target: { value: '2026-11-01' } }); tree = render();
  elements(tree).find(node => node.type === 'button' && text(node) === 'Confirm application').props.onClick();
  assert.deepEqual(actions[0], { id: 'email-1', action: { action: 'create', companyName: 'Agoda', roleTitle: 'Intern', appliedDate: '2026-11-01', confirmedStage: 'REJECTED' } });
  props.item = { ...page.items[0], error: 'Email no longer available' }; tree = render();
  assert.equal(elements(tree).find(node => node.type === 'fieldset').props.disabled, true);
  elements(tree).find(node => node.type === 'button' && text(node) === 'Ignore this email').props.onClick();
  assert.deepEqual(actions[1], { id: 'email-1', action: { action: 'ignore' } });
});

test('an unclear preview cannot silently create an Applied card; user must select the email status', async t => {
  const { EmailReview, state } = await renderFixture(t); const actions = [];
  const props = { item: { ...page.items[0], detectedStage: null }, applications: [], disabled: false, onAction: async (_id, action) => { actions.push(action); } };
  const render = () => { state.index = 0; return EmailReview(props); };
  let tree = render(); elements(tree).find(node => node.type === 'button' && text(node) === 'Create application').props.onClick(); tree = render();
  elements(tree).find(node => node.type === 'input' && node.props.type === 'date').props.onChange({ target: { value: '2026-11-01' } }); tree = render();
  assert.equal(elements(tree).find(node => node.type === 'button' && text(node) === 'Confirm application').props.disabled, true);
  const status = elements(tree).find(node => node.type === 'select'); assert.equal(status.props.value, '');
  status.props.onChange({ target: { value: 'REJECTED' } }); tree = render();
  const confirm = elements(tree).find(node => node.type === 'button' && text(node) === 'Confirm application'); assert.equal(confirm.props.disabled, false); confirm.props.onClick();
  assert.equal(actions[0].confirmedStage, 'REJECTED');
});

test('reviewed sent emails show their direction and conversation without offering an employer status change', async t => {
  const { EmailReview, state } = await renderFixture(t); const actions = [];
  const item = { ...page.items[0], direction: 'sent', threadId: 'secondary-thread', suggestedApplicationId: 'existing-card', detectedStage: 'INTERVIEW' };
  state.index = 0;
  const tree = EmailReview({ item, applications: [{ id: 'existing-card', companyName: 'Agoda', roleTitle: 'Intern' }], disabled: false,
    onAction: async (id, action) => { actions.push({ id, action }); } });
  assert.match(text(tree), /This records an email you sent/);
  assert.doesNotMatch(text(tree), /Status from this email|Received /);
  const link = elements(tree).find(node => node.type === 'a');
  assert.equal(link.props.href, 'https://mail.google.com/mail/u/0/#all/secondary-thread');
  const confirm = elements(tree).find(node => node.type === 'button' && text(node) === 'Confirm link');
  assert.equal(confirm.props.disabled, false); confirm.props.onClick();
  assert.deepEqual(actions[0], { id: item.id, action: { action: 'link', applicationId: 'existing-card', confirmedStage: 'APPLIED' } });
});

test('recovered email selects its existing card and prevents creating a duplicate', async t => {
  const { EmailReview, state } = await renderFixture(t); const actions = [];
  const item = { ...page.items[0], detectedStage: null, recovery: true, suggestedApplicationId: 'existing-card' };
  const render = () => { state.index = 0; return EmailReview({ item, applications: [], disabled: false, onAction: async (id, action) => { actions.push({ id, action }); } }); };
  let tree = render();
  assert.equal(elements(tree).find(node => node.type === 'button' && text(node) === 'Create application').props.disabled, true);
  const selects = elements(tree).filter(node => node.type === 'select');
  assert.equal(selects[0].props.value, 'existing-card'); assert.equal(selects[0].props.disabled, true);
  assert.ok(text(tree).includes('This earlier review left the application as Applied'));
  selects[1].props.onChange({ target: { value: 'REJECTED' } }); tree = render();
  elements(tree).find(node => node.type === 'button' && text(node) === 'Confirm link').props.onClick();
  assert.deepEqual(actions[0], { id: 'email-1', action: { action: 'link', applicationId: 'existing-card', confirmedStage: 'REJECTED' } });
});

test('review loading and errors are distinct from a successful empty result', async t => {
  const { GmailReviewPanel, state } = await renderFixture(t);
  const render = values => { state.values = values; state.index = 0; return GmailReviewPanel({ applications: [], onClose() {}, onResolved() {} }); };
  assert.ok(text(render([null, true])).includes('Loading email previews'));
  const failed = render([null, false, false, 'Gmail unavailable']);
  assert.ok(text(failed).includes('Gmail unavailable')); assert.equal(text(failed).includes('No emails need review'), false);
  assert.ok(text(render([{ items: [], total: 0, offset: 0, hasMore: false }, false])).includes('No emails need review'));
});
