import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
function compile(source) {
  return dataModule(ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React
  } }).outputText);
}
const routing = readFileSync(new URL('../src/features/landing/landingRouting.ts', import.meta.url), 'utf8');
const { shouldShowLanding } = await import(compile(routing));
const route = { pathname: '/', search: '', hash: '', hasUser: false, hasSession: false, authExchanging: false, isSharing: false };

test('the public home is available to signed-out visitors, including section anchors', () => {
  assert.equal(shouldShowLanding(route), true);
  assert.equal(shouldShowLanding({ ...route, hash: '#features' }), true);
  assert.equal(shouldShowLanding({ ...route, hash: '#how-it-works' }), true);
  assert.equal(shouldShowLanding({ ...route, pathname: '///' }), true);
});

test('existing sessions, loading callbacks, profile, legal and workspace routes never become the landing page', () => {
  for (const state of [{ hasUser: true }, { hasSession: true }, { authExchanging: true }, { isSharing: true }]) {
    assert.equal(shouldShowLanding({ ...route, ...state }), false);
  }
  for (const pathname of ['/profile', '/privacy', '/privacy-policy', '/terms', '/terms-of-service', '/app']) {
    assert.equal(shouldShowLanding({ ...route, pathname }), false);
  }
  for (const search of ['?auth_code=fixture', '?token=fixture', '?auth_code=', '?account_action=delete']) {
    assert.equal(shouldShowLanding({ ...route, search }), false);
  }
});

test('incoming PWA shares retain their existing flow in both query and hash form', () => {
  for (const key of ['url', 'text', 'title']) {
    assert.equal(shouldShowLanding({ ...route, search: `?${key}=fixture` }), false);
    assert.equal(shouldShowLanding({ ...route, hash: `#${key}=fixture` }), false);
  }
  assert.equal(shouldShowLanding({ ...route, search: '?url=' }), true);
});

function nodes(node) {
  return !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
}
function text(node) {
  return node == null || typeof node === 'boolean' ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node === 'object' ? text(node.props?.children) : String(node);
}
let version = 0;
async function setup(t) {
  const state = { view: 'board', starts: 0, themeChanges: 0 };
  globalThis.__landingHarness = state;
  t.after(() => { delete globalThis.__landingHarness; });
  const react = import.meta.resolve('react');
  const hooks = dataModule(`export * from '${react}'; export {default} from '${react}';
    export const useState = () => [globalThis.__landingHarness.view, value => {globalThis.__landingHarness.view=value}];`);
  const theme = dataModule('export const useTheme=()=>({theme:"dark",toggleTheme:()=>{globalThis.__landingHarness.themeChanges++}});');
  const source = readFileSync(new URL('../src/pages/LandingPage.tsx', import.meta.url), 'utf8')
    .replace("from 'react'", `from '${hooks}'`)
    .replace("from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`)
    .replace("from '../context/ThemeContext.js'", `from '${theme}'`)
    .replace("import '../styles/landing.css';", '') + `\nexport {WorkspacePreview}; // fixture ${version++}`;
  const components = await import(compile(source));
  return { state, ...components, render: () => components.LandingPage({ onStartTracking: () => { state.starts++; } }) };
}

test('artwork has responsive PNG candidates, stable dimensions, a prioritized hero and lazy feature images', async t => {
  const { render } = await setup(t);
  const artwork = nodes(render()).filter(node => node.type === 'img' && node.props.src.startsWith('/landing/'));
  assert.equal(artwork.length, 3);
  assert.equal(artwork[0].props.fetchPriority, 'high');
  assert.notEqual(artwork[0].props.loading, 'lazy');
  for (const image of artwork) {
    assert.ok(image.props.width > 0 && image.props.height > 0);
    assert.ok(image.props.sizes.includes('max-width: 760px'));
    const candidates = image.props.srcSet.split(', ');
    assert.equal(candidates.length, 3);
    for (const candidate of candidates) {
      const [url, descriptor] = candidate.split(' ');
      const bytes = readFileSync(new URL('../public' + url, import.meta.url));
      assert.equal(bytes.readUInt32BE(16), parseInt(descriptor));
      assert.equal(bytes[25], 6, 'PNG keeps an alpha channel');
      const original = readFileSync(new URL('../public' + url.replace(/-\d+\.png$/, '.png'), import.meta.url));
      assert.ok(bytes.length < original.length);
      assert.equal(bytes.readUInt32BE(16) / bytes.readUInt32BE(20), original.readUInt32BE(16) / original.readUInt32BE(20));
    }
  }
  assert.ok(artwork.slice(1).every(image => image.props.loading === 'lazy'));
});

test('all sign-in and start actions use the provided login handler; the theme toggle remains functional', async t => {
  const { state, render } = await setup(t);
  const tree = render();
  const starts = nodes(tree).filter(node => node.type === 'button' && /^(Sign in|Start tracking)/.test(text(node)));
  assert.equal(starts.length, 5);
  for (const action of starts) action.props.onClick();
  assert.equal(state.starts, 5);
  const theme = nodes(tree).find(node => node.type === 'button' && node.props['aria-label'] === 'Switch to light theme');
  theme.props.onClick(); assert.equal(state.themeChanges, 1);
});

test('section links have real targets, legal routes remain public and FAQs use native disclosures', async t => {
  const { render } = await setup(t); const tree = render();
  const ids = new Set(nodes(tree).map(node => node.props?.id).filter(Boolean));
  for (const link of nodes(tree).filter(node => node.type === 'a' && node.props.href.startsWith('#'))) {
    assert.ok(ids.has(link.props.href.slice(1)), `Missing section ${link.props.href}`);
  }
  assert.ok(nodes(tree).some(node => node.type === 'a' && node.props.href === '/privacy'));
  assert.ok(nodes(tree).some(node => node.type === 'a' && node.props.href === '/terms'));
  assert.equal(nodes(tree).filter(node => node.type === 'details').length, 4);
  const art = nodes(tree).filter(node => node.type === 'img' && node.props.src.startsWith('/landing/'));
  assert.equal(art.length, 3); assert.ok(art.every(node => node.props.alt));
  assert.match(text(tree), /You review and send every email/);
});

test('the example preview switches from Board to List without signing in or changing application data', async t => {
  const { state, WorkspacePreview } = await setup(t);
  let tree = WorkspacePreview();
  assert.match(text(tree), /Example workspace/);
  assert.match(text(tree), /Illustrative data/);
  assert.equal(nodes(tree).filter(node => node.props?.className === 'landing-demo-card').length, 3);
  nodes(tree).find(node => node.type === 'button' && text(node) === 'List').props.onClick();
  tree = WorkspacePreview();
  assert.equal(nodes(tree).filter(node => node.props?.className === 'landing-demo-list-row').length, 3);
  assert.match(text(tree), /Northstar Studio/); assert.match(text(tree), /Assessment/);
  assert.equal(state.starts, 0);
  nodes(tree).find(node => node.type === 'button' && text(node) === 'Board').props.onClick();
  assert.equal(nodes(WorkspacePreview()).filter(node => node.props?.className === 'landing-demo-card').length, 3);
});
