import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const react = import.meta.resolve('react');
const hooks = dataModule(`export {default} from '${react}';
  export const useRef=()=>globalThis.__profileClose.ref;
  export const useEffect=effect=>{globalThis.__profileClose.effect=effect;};`);
const source = readFileSync(new URL('../src/features/profile/components/ProfileDropdown.tsx', import.meta.url), 'utf8')
  .replace("from 'react'", `from '${hooks}'`)
  .replace("from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`);
const { ProfileDropdown } = await import(dataModule(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React }
}).outputText));

function fixture(t) {
  let cleanup;
  t.after(() => cleanup?.());
  const listeners = new Map();
  const inside = {}; const avatarIcon = {}; const outside = {};
  const state = { ref: { current: { contains: target => target === inside } }, effect: null };
  for (const [name, value] of Object.entries({
    __profileClose: state,
    document: {
      addEventListener: (type, listener) => listeners.set(type, listener),
      removeEventListener: (type, listener) => { if (listeners.get(type) === listener) listeners.delete(type); }
    }
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name));
  }
  let open = true; let closes = 0;
  const props = {
    isOpen: true, user: { id: 'owner', email: 'owner@example.test' },
    onClose: () => { open = false; closes++; }, onEditProfile: () => {}, onLogout: () => {},
    triggerRef: { current: { contains: target => target === avatarIcon } }
  };
  ProfileDropdown(props);
  cleanup = state.effect();
  return { props, listeners, inside, avatarIcon, outside,
    isOpen: () => open, closes: () => closes, toggle: () => { open = !open; }, cleanup, state };
}

test('avatar mouse-down followed by its click closes the open profile menu once', t => {
  const f = fixture(t);
  f.listeners.get('mousedown')({ target: f.avatarIcon });
  assert.equal(f.closes(), 0, 'outside handler must leave the trigger click in control');
  f.toggle();
  assert.equal(f.isOpen(), false);
});

test('menu content stays open, outside clicks and Escape still close it', t => {
  const f = fixture(t);
  f.listeners.get('mousedown')({ target: f.inside });
  f.listeners.get('keydown')({ key: 'Tab' });
  assert.equal(f.closes(), 0);
  f.listeners.get('mousedown')({ target: f.outside });
  assert.equal(f.closes(), 1);
  f.listeners.get('keydown')({ key: 'Escape' });
  assert.equal(f.closes(), 2);
  f.cleanup();
  assert.equal(f.listeners.size, 0);
  assert.equal(ProfileDropdown({ ...f.props, isOpen: false }), null);
  assert.equal(f.state.effect(), undefined);
  assert.equal(f.listeners.size, 0);
});

test('profile and onboarding retain different account keys across open/close renders', () => {
  const app = ts.createSourceFile('App.tsx', readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const keys = new Map();
  function visit(node) {
    if (ts.isJsxSelfClosingElement(node) && ['ProfilePopover', 'OnboardingGuide'].includes(node.tagName.getText(app))) {
      const key = node.attributes.properties.find(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(app) === 'key');
      assert.ok(key?.initializer && ts.isJsxExpression(key.initializer));
      keys.set(node.tagName.getText(app), key.initializer.expression.getText(app));
    }
    ts.forEachChild(node, visit);
  }
  visit(app);
  assert.equal(keys.size, 2);
  const evaluate = (name, user) => Function('user', `return (${keys.get(name)});`)(user);
  for (const id of ['first-account', 'second-account']) {
    const user = { id };
    assert.notEqual(evaluate('ProfilePopover', user), evaluate('OnboardingGuide', user));
    assert.equal(evaluate('ProfilePopover', user), evaluate('ProfilePopover', { id }));
  }
  assert.notEqual(evaluate('ProfilePopover', { id: 'first-account' }), evaluate('ProfilePopover', { id: 'second-account' }));
});
