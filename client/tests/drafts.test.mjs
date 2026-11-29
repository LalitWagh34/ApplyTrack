import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  return `data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } }).outputText).toString('base64')}`;
}
const cacheUrl = moduleUrl('../src/features/applications/cache/applicationsCache.ts');
const { applicationsCache } = await import(cacheUrl);
const { draftWorkspace, templateDraft, copyDraftText } = await import(moduleUrl('../src/features/followups/draftWorkspace.ts', [["from '../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`]]));
const config = 'data:text/javascript,export const API_BASE_URL = "/api"; export const API_ENDPOINTS = { FOLLOWUPS: "/followups" };';
const settings = 'data:text/javascript,export const aiSettings = { get: () => ({mode: "free"}), notifyUsageUpdated: () => {} };';
const { followupsApi } = await import(moduleUrl('../src/features/followups/api/followupsApi.ts', [["from '../../../config/api.config.js'", `from '${config}'`], ["from '../../ai/aiSettings.js'", `from '${settings}'`]]));
function globalValue(t, name, value) {
  const old = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => old ? Object.defineProperty(globalThis, name, old) : Reflect.deleteProperty(globalThis, name));
}
function storage(t) {
  let user = 'a';
  globalValue(t, 'localStorage', { getItem: () => `fixture.${Buffer.from(JSON.stringify({ userId: user })).toString('base64url')}.fixture` });
  applicationsCache.clear();
  t.after(() => applicationsCache.clear());
  return value => { user = value; };
}
test('draft edits and retry identifiers survive reopening, are bounded, and never cross accounts', t => {
  const switchUser = storage(t);
  const snapshot = { draft: { ...templateDraft('Acme', 'Engineer', 'polite_nudge'), body: 'My edited message' }, tone: 'polite_nudge', edited: true, requestId: 'retry-a', expectedFollowUpCount: 0 };
  draftWorkspace.save('a', snapshot);
  assert.equal(draftWorkspace.read('a').draft.body, 'My edited message');
  assert.equal(draftWorkspace.read('a').requestId, 'retry-a');
  for (let i = 0; i < 20; i++) draftWorkspace.save(String(i), snapshot);
  assert.equal(draftWorkspace.read('a'), null);
  switchUser('b'); assert.equal(draftWorkspace.read('19'), null);
  switchUser('a'); assert.equal(draftWorkspace.read('19'), null);
});
test('all template tones are labelled non-AI and never invent a shipped project', () => {
  for (const tone of ['polite_nudge', 'value_add', 'polite_breakup']) {
    const draft = templateDraft('Acme', 'Engineer', tone, 'thread-a');
    assert.equal(draft.isAiGenerated, false); assert.equal(draft.threadId, 'thread-a');
    assert.match(draft.body, /Acme/); assert.doesNotMatch(draft.body, /recently shipped|recently built/);
  }
});
test('clipboard denial reports failure and fallback cleanup restores focus', async t => {
  let removed = false, focused = false;
  class Element { isConnected = true; focus() { focused = true; } }
  globalValue(t, 'HTMLElement', Element);
  globalValue(t, 'window', { isSecureContext: true });
  globalValue(t, 'navigator', { clipboard: { writeText: async () => { throw new Error('denied'); } } });
  globalValue(t, 'document', { activeElement: new Element(), body: { appendChild() {} }, execCommand: () => false,
    createElement: () => ({ style: {}, focus() {}, select() {}, setSelectionRange() {}, remove() { removed = true; } }) });
  assert.equal(await copyDraftText('Private text'), false); assert.equal(removed, true); assert.equal(focused, true);
});
test('allowance and AI errors preserve the server limit; sent retries carry the same confirmation ID', async t => {
  storage(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { used: 3, limit: 3 } })));
  assert.deepEqual(await followupsApi.getAiUsage(), { used: 3, limit: 3 });
  fetch.mock.mockImplementation(async () => new Response('{"error":"Your daily AI allowance is used up."}', { status: 429 }));
  await assert.rejects(followupsApi.generateDraft('a'), /daily AI allowance/);
  fetch.mock.mockImplementation(async () => new Response('{}'));
  await followupsApi.markSent('a', 'Edited body', 'request-a', 2);
  await followupsApi.markSent('a', 'Edited body', 'request-a', 2);
  const payloads = fetch.mock.calls.slice(-2).map(call => JSON.parse(call.arguments[1].body));
  assert.deepEqual(payloads[0], payloads[1]);
  assert.deepEqual(payloads[0], { draftBody: 'Edited body', requestId: 'request-a', expectedFollowUpCount: 2 });
});
