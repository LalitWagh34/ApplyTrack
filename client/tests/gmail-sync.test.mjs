import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function dataModule(source) {
  return `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
}
function componentModule(path, replacements) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  return dataModule(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React }
  }).outputText);
}
const react = import.meta.resolve('react');
// Static element inspection needs no DOM; Navbar's dropdown starts closed.
const hooks = dataModule(`export * from '${react}'; export { default } from '${react}';
  export const useState = initial => [initial, () => {}];
  export const useRef = initial => ({current: initial});
  export const useEffect = () => {};`);
const imports = [
  ["from 'react'", `from '${hooks}'`],
  ["from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`]
];
const statusUrl = componentModule('../src/components/GmailSyncStatus.tsx', imports);
const { GmailSyncStatus } = await import(statusUrl);
const { GmailSyncFeedback } = await import(componentModule('../src/components/GmailSyncFeedback.tsx', imports));
const { Navbar } = await import(componentModule('../src/components/Navbar.tsx', [
  ...imports,
  ["from '../context/ThemeContext.js'", `from '${dataModule("export const useTheme = () => ({theme: 'light', toggleTheme: () => {}});")}'`],
  ["from '../features/profile/components/ProfileDropdown.js'", `from '${dataModule('export const ProfileDropdown = () => null;')}'`],
  ["from './GmailSyncStatus.js'", `from '${statusUrl}'`]
]));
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
const expiryCases = [null, '2020-01-01T00:00:00Z', 'invalid', '2030-01-01T00:00:00Z'];

test('unmatched status emails show a review notice and an explicit action to add the missing application', () => {
  let additions = 0;
  const tree = GmailSyncFeedback({ feedback: { kind: 'review', message: 'One email needs matching.' }, onDismiss() {}, onSettings() {}, onReview: () => { additions++; } });
  assert.ok(text(tree).includes('Some emails need matching'));
  assert.equal(text(tree).includes('Gmail is up to date'), false);
  elements(tree).find(element => element.type === 'button' && text(element) === 'Review emails').props.onClick();
  assert.equal(additions, 1);
});

test('expired Gmail permissions offer reconnect even while the account remains linked', () => {
  let connections = 0;
  const tree = GmailSyncStatus({ user: { id: 'a', hasGoogleLinked: true }, isSyncing: false,
    lastManualSyncAt: null, error: 'Gmail permission expired. Reconnect Gmail and try again.',
    onConnect: () => { connections++; }, onSync: () => assert.fail('Must reconnect') });
  const button = elements(tree).find(element => element.type === 'button');
  assert.equal(text(button), 'Reconnect Gmail');
  button.props.onClick();
  assert.equal(connections, 1);
});

test('navbar Sync uses manual sync for linked Gmail regardless of watch status', () => {
  for (const googleWatchExpiry of expiryCases) {
    let syncs = 0;
    let logins = 0;
    const tree = Navbar({
      activeView: 'board', setActiveView() {}, pendingFollowUpsCount: 0, totalApplicationsCount: 0,
      searchQuery: '', setSearchQuery() {}, onOpenNewModal() {},
      user: { id: 'a', email: 'a@example.test', hasGoogleLinked: true, googleWatchExpiry },
      onOpenLogin: () => { logins++; }, onLogout() {}, onSyncGmail: () => { syncs++; }
    });
    const sync = elements(tree).find(element => element.type === 'button' && element.props.title?.includes('Scan Gmail'));
    assert.ok(sync);
    assert.ok(text(sync).includes('Sync Gmail'));
    sync.props.onClick();
    assert.deepEqual([syncs, logins], [1, 0]);
  }
});

test('primary action restores its readable filled-button colour after hovering', () => {
  const tree = Navbar({ activeView: 'analytics', setActiveView() {}, pendingFollowUpsCount: 0, totalApplicationsCount: 0,
    searchQuery: '', setSearchQuery() {}, onOpenNewModal() {}, user: null, onOpenLogin() {}, onLogout() {} });
  const action = elements(tree).find(element => element.type === 'button' && text(element) === 'New');
  assert.ok(action);
  const style = {};
  action.props.onMouseEnter({ currentTarget: { style } });
  assert.equal(style.backgroundColor, 'var(--action-hover)');
  action.props.onMouseLeave({ currentTarget: { style } });
  assert.equal(style.backgroundColor, 'var(--action-bg)');
});

test('status keeps manual sync available when automatic tracking is inactive or fails', () => {
  for (const googleWatchExpiry of expiryCases) {
    for (const error of [null, 'Automatic tracking could not be started.']) {
      let syncs = 0;
      let logins = 0;
      const tree = GmailSyncStatus({
        user: { id: 'a', email: 'a@example.test', hasGoogleLinked: true, googleWatchExpiry },
        isSyncing: false, lastManualSyncAt: null, error,
        onConnect: () => { logins++; }, onSync: () => { syncs++; }
      });
      const action = elements(tree).find(element => element.type === 'button');
      action.props.onClick();
      assert.deepEqual([syncs, logins], [1, 0]);
      if (!error && googleWatchExpiry !== expiryCases[3]) {
        assert.ok(text(tree).includes('manual sync is available'));
      }
    }
  }
});

test('a signed-in account without a Gmail connection still offers Connect Gmail', () => {
  let connects = 0;
  const tree = GmailSyncStatus({
    user: { id: 'a', email: 'a@example.test', hasGoogleLinked: false },
    isSyncing: false, lastManualSyncAt: null, error: null,
    onConnect: () => { connects++; }, onSync: () => assert.fail('Unlinked account must connect first')
  });
  const action = elements(tree).find(element => element.type === 'button');
  assert.equal(text(action), 'Connect Gmail');
  action.props.onClick();
  assert.equal(connects, 1);
});

test('navbar sends a signed-in account without Gmail to Connections instead of login', () => {
  let connections = 0;
  const tree = Navbar({ activeView: 'board', setActiveView() {}, pendingFollowUpsCount: 0, totalApplicationsCount: 0,
    onOpenNewModal() {}, user: { id: 'a', email: 'a@example.test', googleId: 'google-a', hasGoogleLinked: false },
    onOpenLogin: () => assert.fail('Already signed in'), onLogout() {},
    onConnectGmail: () => { connections++; }, onSyncGmail: () => assert.fail('Gmail is not connected') });
  const button = elements(tree).find(element => element.type === 'button' && text(element).includes('Connect Gmail'));
  assert.ok(button);
  button.props.onClick();
  assert.equal(connections, 1);
});
