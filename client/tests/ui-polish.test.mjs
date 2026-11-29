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
const scrollLockUrl = moduleUrl('../src/hooks/documentScrollLock.ts');
const listPresentationUrl = moduleUrl('../src/features/applications/listPresentation.ts', [["from '../kanban/pipelinePresentation.js'", `from '${moduleUrl('../src/features/kanban/pipelinePresentation.ts')}'`]]);
const { WorkspaceLoading, WorkspaceLoadError } = await import(moduleUrl('../src/components/ui/WorkspaceLoading.tsx', imports));
const { ApplicationsListView } = await import(moduleUrl('../src/features/applications/components/ApplicationsListView.tsx', [
  ["from '../listPresentation.js'", `from '${listPresentationUrl}'`],
  ...imports, ["from '../../../components/ui/CompanyLogo.js'", `from '${dataModule('export const CompanyLogo = () => null;')}'`]
]));

test('loading and retry screens distinguish pending requests from an empty application list', () => {
  for (const view of ['board', 'list', 'profile', 'saved', 'insights']) {
    const html = renderToStaticMarkup(createElement(WorkspaceLoading, { view }));
    assert.match(html, /aria-busy="true"/);
    assert.match(html, view === 'profile' ? /Loading your profile/ : view === 'saved' ? /Loading your saved jobs/ : view === 'insights' ? /Loading your insights/ : /Loading your applications/);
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
  const { useDialogFocus } = await import(moduleUrl('../src/hooks/useDialogFocus.ts', [["from 'react'", `from '${hooks}'`], ["from './documentScrollLock.js'", `from '${scrollLockUrl}'`]]));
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

test('modal scroll lock preserves the page position and prior styles until the last dialog closes', async t => {
  const descriptors = new Map(['document', 'window'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  class Style {
    values = new Map(); priorities = new Map();
    getPropertyValue(name) { return this.values.get(name) || ''; }
    getPropertyPriority(name) { return this.priorities.get(name) || ''; }
    setProperty(name, value, priority = '') { this.values.set(name, value); this.priorities.set(name, priority); }
    removeProperty(name) { this.values.delete(name); this.priorities.delete(name); }
  }
  const body = { style: new Style() }; const root = { style: new Style(), clientWidth: 980 };
  body.style.setProperty('overflow', 'auto', 'important'); body.style.setProperty('padding-right', '8px');
  root.style.setProperty('scroll-behavior', 'smooth'); let restores = 0;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { body, documentElement: root } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { scrollX: 12, scrollY: 640, innerWidth: 1000,
    getComputedStyle: () => ({ paddingRight: '8px' }), scrollTo: (x, y) => { restores++; assert.equal(x, 12); assert.equal(y, 640); assert.equal(root.style.getPropertyValue('scroll-behavior'), 'auto'); }
  } });
  const { lockDocumentScroll } = await import(scrollLockUrl); const first = lockDocumentScroll(); const second = lockDocumentScroll();
  t.after(() => { first(); second(); for (const [key, value] of descriptors) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); } });
  assert.equal(body.style.getPropertyValue('position'), 'fixed'); assert.equal(body.style.getPropertyValue('top'), '-640px');
  assert.equal(body.style.getPropertyValue('left'), '-12px'); assert.equal(body.style.getPropertyValue('padding-right'), '28px');
  assert.equal(root.style.getPropertyValue('overflow'), 'hidden'); first(); first(); assert.equal(restores, 0);
  assert.equal(body.style.getPropertyValue('position'), 'fixed'); second(); assert.equal(restores, 1);
  assert.equal(body.style.getPropertyValue('position'), ''); assert.equal(body.style.getPropertyValue('overflow'), 'auto');
  assert.equal(body.style.getPropertyPriority('overflow'), 'important'); assert.equal(body.style.getPropertyValue('padding-right'), '8px');
  assert.equal(root.style.getPropertyValue('overflow'), ''); assert.equal(root.style.getPropertyValue('overscroll-behavior'), '');
  assert.equal(root.style.getPropertyValue('scroll-behavior'), 'smooth');
});
