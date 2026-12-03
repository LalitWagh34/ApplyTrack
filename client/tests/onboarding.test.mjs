import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  return dataModule(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React } }).outputText);
}
const stateUrl = moduleUrl('../src/features/onboarding/onboardingState.ts');
const { TOUR_STEPS, shouldIntroduceWorkspace, hasLocalTourCompletion, rememberTourCompletion } = await import(stateUrl);
const react = import.meta.resolve('react');
const hooks = dataModule(`export * from '${react}'; export { default } from '${react}';
  export const useState=initial=>{const h=globalThis.__onboardingHooks;const i=h.cursor++;if(!h.slots[i])h.slots[i]={value:typeof initial==='function'?initial():initial};return [h.slots[i].value,value=>{h.slots[i].value=typeof value==='function'?value(h.slots[i].value):value;h.changed=true}];};
  export const useRef=initial=>{const h=globalThis.__onboardingHooks;const i=h.cursor++;if(!h.slots[i])h.slots[i]={current:initial};return h.slots[i];};
  export const useEffect=(effect,deps)=>{const h=globalThis.__onboardingHooks;const i=h.cursor++;const old=h.slots[i];if(!old||deps.some((dep,index)=>!Object.is(dep,old.deps[index]))){h.effects.push(effect);h.slots[i]={deps};}};`);
const imports = [["from 'react'", `from '${hooks}'`], ["from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`]];
const { OnboardingTour } = await import(moduleUrl('../src/features/onboarding/OnboardingTour.tsx', [
  ...imports,
  ["from 'react-dom'", `from '${dataModule('export const createPortal=node=>node;')}'`],
  ["from '../../hooks/useDialogFocus.js'", `from '${dataModule('export const useDialogFocus=()=>({current:null});')}'`],
  ["from './onboardingState.js'", `from '${stateUrl}'`],
  ["import './onboarding.css';", '']
]));
const cache = dataModule(`export const applicationsCache={getSession:()=>globalThis.__onboardingFixture.session,isSameSession:session=>Boolean(session&&globalThis.__onboardingFixture.session?.token===session.token&&globalThis.__onboardingFixture.session?.generation===session.generation)};`);
const profile = dataModule('export const profileApi={updateProfile:payload=>globalThis.__onboardingFixture.updateProfile(payload)};');
const { OnboardingGuide, saveTourCompletion } = await import(moduleUrl('../src/features/onboarding/OnboardingGuide.tsx', [
  ...imports,
  ["from '../applications/cache/applicationsCache.js'", `from '${cache}'`],
  ["from '../profile/api/profileApi.js'", `from '${profile}'`],
  ["from './onboardingState.js'", `from '${stateUrl}'`],
  ["from './OnboardingTour.js'", `from '${dataModule('export function OnboardingTour(){return null;}')}'`]
]));
const user = overrides => ({ id: 'owner', email: 'owner@example.test', hasGoogleLinked: false, ...overrides });
function globalValue(t, name, value) {
  const old = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => old ? Object.defineProperty(globalThis, name, old) : Reflect.deleteProperty(globalThis, name));
}
function setup(t) {
  const storage = new Map();
  globalValue(t, 'localStorage', { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) });
  globalValue(t, 'document', { body: {} });
  const fixture = { session: { userId: 'owner', token: 'owner-token', generation: 1 }, writes: [], completions: [], handled: 0,
    updateProfile: async payload => { fixture.writes.push(payload); return user({ preferences: { onboardingCompleted: true } }); } };
  globalValue(t, '__onboardingFixture', fixture);
  const state = { cursor: 0, slots: [], effects: [], changed: false };
  globalValue(t, '__onboardingHooks', state);
  function render(component, props) {
    let result;
    for (let attempt = 0; attempt < 8; attempt++) {
      state.cursor = 0; state.changed = false;
      result = component(props);
      for (const effect of state.effects.splice(0)) effect();
      if (!state.changed) return result;
    }
    throw new Error('Fixture kept rerendering');
  }
  const props = { user: user(), ready: true, afterLogin: true, openRequest: 0,
    onAutomaticHandled: () => { fixture.handled++; }, onCompleted: id => fixture.completions.push(id), onNavigate() {} };
  return { fixture, storage, state, props, render };
}
const elements = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(elements) : [node, ...elements(node.props?.children)];
const text = node => node == null || typeof node === 'boolean' ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node === 'object' ? text(node.props?.children) : String(node);
const button = (tree, label) => elements(tree).find(node => node.type === 'button' && text(node) === label);

test('automatic welcome requires a genuine completed login and skips connected, completed and deletion accounts', t => {
  setup(t);
  assert.equal(shouldIntroduceWorkspace(user(), true, true), true);
  assert.equal(shouldIntroduceWorkspace(user(), false, true), false);
  assert.equal(shouldIntroduceWorkspace(user(), true, false), false);
  for (const changes of [{ hasGoogleLinked: true }, { preferences: { onboardingCompleted: true } }, { deletionReady: true }, { accountDeletionPending: true }]) {
    assert.equal(shouldIntroduceWorkspace(user(changes), true, true), false);
  }
  rememberTourCompletion('owner');
  assert.equal(shouldIntroduceWorkspace(user(), true, true), false);
  assert.equal(shouldIntroduceWorkspace(user({ id: 'another-owner' }), true, true), true);
});

test('the guide defers for loading and other dialogs, opens once, and can be reopened from Help', t => {
  const { props, fixture, render } = setup(t);
  props.ready = false;
  assert.equal(render(OnboardingGuide, props), null);
  assert.equal(fixture.handled, 0);
  props.ready = true;
  const tour = render(OnboardingGuide, props);
  assert.equal(tour.type.name, 'OnboardingTour');
  assert.equal(fixture.handled, 1);
  tour.props.onDismiss();
  assert.equal(render(OnboardingGuide, props), null);
  assert.equal(fixture.handled, 1);
  props.openRequest++;
  assert.equal(render(OnboardingGuide, props).type.name, 'OnboardingTour');
});

test('connected users get no automatic prompt and can still use Help', t => {
  const { props, render } = setup(t);
  props.user = user({ hasGoogleLinked: true });
  assert.equal(render(OnboardingGuide, props), null);
  props.openRequest++;
  assert.equal(render(OnboardingGuide, props).props.gmailConnected, true);
});

test('completion saves a one-way account preference without changing tracking settings', async t => {
  const { fixture } = setup(t);
  await saveTourCompletion(user(), id => fixture.completions.push(id));
  assert.deepEqual(fixture.writes, [{ onboardingCompleted: true }]);
  assert.equal(hasLocalTourCompletion('owner'), true);
  assert.equal(hasLocalTourCompletion('another-owner'), false);
  await saveTourCompletion(user({ preferences: { onboardingCompleted: true } }), () => {});
  assert.equal(fixture.writes.length, 1);
});

test('offline dismissal stays dismissed locally and its preference retries on a later login', async t => {
  const { fixture, props, render } = setup(t);
  fixture.updateProfile = async () => { throw new Error('Offline'); };
  await saveTourCompletion(user(), () => {});
  assert.equal(hasLocalTourCompletion('owner'), true);
  fixture.updateProfile = async payload => { fixture.writes.push(payload); return user(); };
  assert.equal(render(OnboardingGuide, props), null);
  await Promise.resolve();
  assert.deepEqual(fixture.writes, [{ onboardingCompleted: true }]);
});

test('account changes fence late saves, dismissals and navigation', async t => {
  const { fixture, props, render } = setup(t);
  let release;
  fixture.updateProfile = () => new Promise(resolve => { release = resolve; });
  const pending = saveTourCompletion(user(), id => fixture.completions.push(id));
  fixture.session = { userId: 'other', token: 'other-token', generation: 2 };
  release(user()); await pending;
  assert.deepEqual(fixture.completions, ['owner']);
  assert.equal(render(OnboardingGuide, props), null);
  fixture.completions.length = 0;
  await saveTourCompletion(user(), id => fixture.completions.push(id));
  assert.deepEqual(fixture.completions, []);
});

test('tour explains all four features, locations and optional Gmail without starting OAuth', t => {
  const { render } = setup(t);
  let dismissed = 0; const destinations = [];
  const props = { gmailConnected: false, onDismiss: () => { dismissed++; }, onNavigate: destination => destinations.push(destination) };
  let tree = render(OnboardingTour, props);
  assert.ok(text(tree).includes('Keep good opportunities close.'));
  assert.equal(elements(tree).find(node => node.props?.role === 'dialog').props['aria-modal'], 'true');
  for (let index = 0; index < TOUR_STEPS.length; index++) {
    tree = render(OnboardingTour, props);
    const step = TOUR_STEPS[index];
    assert.ok(text(tree).includes(step.title));
    for (const location of step.locations) assert.ok(text(tree).includes(location));
    const image = elements(tree).find(node => node.type === 'img');
    assert.equal(image.props.src, step.image);
    const png = readFileSync(new URL('../public' + step.image, import.meta.url));
    assert.ok(png.readUInt32BE(16) > 0);
    button(tree, step.action).props.onClick();
    assert.equal(destinations.at(-1), step.destination);
    if (step.id === 'gmail') assert.ok(text(tree).includes('Connecting is optional'));
    if (index < TOUR_STEPS.length - 1) button(tree, step.id === 'gmail' ? 'Maybe later' : 'Next').props.onClick();
  }
  button(tree, 'Explore Insights').props.onClick();
  assert.equal(destinations.at(-1), 'analytics');
  button(tree, 'Get started').props.onClick();
  assert.equal(dismissed, 1);
});

test('skip and Back work, and a connected mailbox is explained without another consent prompt', t => {
  const { render } = setup(t);
  let dismissed = 0;
  const props = { gmailConnected: true, onDismiss: () => { dismissed++; }, onNavigate() {} };
  let tree = render(OnboardingTour, props);
  button(tree, 'Skip tour ').props.onClick();
  assert.equal(dismissed, 1);
  button(tree, 'Next').props.onClick();
  tree = render(OnboardingTour, props);
  button(tree, 'Back').props.onClick();
  tree = render(OnboardingTour, props);
  assert.ok(text(tree).includes(TOUR_STEPS[0].title));
  button(tree, 'Next').props.onClick();
  tree = render(OnboardingTour, props); button(tree, 'Next').props.onClick();
  tree = render(OnboardingTour, props);
  assert.ok(text(tree).includes('Gmail is already connected'));
  assert.ok(button(tree, 'Open Connections'));
  assert.equal(button(tree, 'Connect Gmail'), undefined);
});
