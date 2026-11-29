import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  return dataModule(ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React
  } }).outputText);
}
const imports = [["from 'react'", `from '${import.meta.resolve('react')}'`], ["from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`]];
const { WorkspaceLoading, WorkspaceLoadError } = await import(moduleUrl('../src/components/ui/WorkspaceLoading.tsx', imports));
const { ApplicationsListView } = await import(moduleUrl('../src/features/applications/components/ApplicationsListView.tsx', [
  ...imports, ["from '../../../components/ui/CompanyLogo.js'", `from '${dataModule('export const CompanyLogo = () => null;')}'`]
]));

test('loading and retry screens distinguish pending requests from an empty application list', () => {
  for (const view of ['board', 'list', 'profile', 'saved']) {
    const html = renderToStaticMarkup(createElement(WorkspaceLoading, { view }));
    assert.match(html, /aria-busy="true"/);
    assert.match(html, view === 'profile' ? /Loading your profile/ : view === 'saved' ? /Loading your saved jobs/ : /Loading your applications/);
    assert.doesNotMatch(html, /No applications/);
  }
  const failure = renderToStaticMarkup(createElement(WorkspaceLoadError, { onRetry() {} }));
  assert.match(failure, /role="alert"/); assert.match(failure, /Try again/);
});

test('empty list has visible first-use and filter recovery actions on every viewport', () => {
  const base = { applications: [], onSelectApplication() {}, onAddApplication() {}, onClearFilters() {} };
  const empty = renderToStaticMarkup(createElement(ApplicationsListView, base));
  assert.match(empty, /No applications yet/); assert.match(empty, /Add application/);
  assert.doesNotMatch(empty, /applications-desktop-table/);
  const filtered = renderToStaticMarkup(createElement(ApplicationsListView, { ...base, hasFilters: true }));
  assert.match(filtered, /No matching applications/); assert.match(filtered, /Clear filters/);
});

test('ghosted applications retain their stage in the list', () => {
  const html = renderToStaticMarkup(createElement(ApplicationsListView, { onSelectApplication() {}, applications: [{
    id: 'fixture', companyName: 'Fixture company', roleTitle: 'Engineer', status: 'GHOSTED', priority: 'MEDIUM',
    appliedDate: '2026-11-01', hasReply: false, followUpCount: 0
  }] }));
  assert.match(html, /Ghosted/);
  assert.doesNotMatch(html, />Applied</);
});

test('modal keyboard focus wraps, Escape respects busy state, and closing restores previous focus', async t => {
  const originals = new Map(['document', 'HTMLElement'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const listeners = new Map(); let cleanup;
  class Element {
    isConnected = true;
    hidden = false;
    focus() { document.activeElement = this; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    closest() { return null; }
  }
  const previous = new Element(); const first = new Element(); const last = new Element();
  const hidden = new Element(); hidden.hidden = true;
  const dialog = new Element();
  dialog.contains = element => [dialog, first, last, hidden].includes(element);
  dialog.querySelectorAll = () => [first, hidden, last];
  const page = { activeElement: previous, body: new Element(), addEventListener: (name, listener) => listeners.set(name, listener), removeEventListener: name => listeners.delete(name) };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: Element });
  t.after(() => { cleanup?.(); for (const [key, value] of originals) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); } });
  globalThis.__dialogFixture = { dialog, setCleanup: value => { cleanup = value; } };
  t.after(() => Reflect.deleteProperty(globalThis, '__dialogFixture'));
  const hooks = dataModule(`export const useRef = initial => ({current: initial === null ? globalThis.__dialogFixture.dialog : initial}); export const useEffect = effect => globalThis.__dialogFixture.setCleanup(effect());`);
  const { useDialogFocus } = await import(moduleUrl('../src/hooks/useDialogFocus.ts', [["from 'react'", `from '${hooks}'`]]));
  let closes = 0;
  useDialogFocus(true, () => closes++);
  assert.equal(page.activeElement, first);
  const key = (value, shiftKey = false) => { let prevented = false; listeners.get('keydown')({ key: value, shiftKey, preventDefault() { prevented = true; } }); return prevented; };
  last.focus(); assert.equal(key('Tab'), true); assert.equal(page.activeElement, first);
  assert.equal(key('Tab', true), true); assert.equal(page.activeElement, last);
  key('Escape'); assert.equal(closes, 1);
  cleanup(); assert.equal(page.activeElement, previous); assert.equal(listeners.size, 0);
  useDialogFocus(true, () => closes++, false); key('Escape'); assert.equal(closes, 1);
});
