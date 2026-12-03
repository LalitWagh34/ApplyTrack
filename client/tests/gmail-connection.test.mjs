import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const compile = source => dataModule(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React }
}).outputText);
let version = 0;
async function setup(t) {
  const storage = new Map([['applytrack_token', 'session-owner'], ['applytrack_user', 'cached-owner']]);
  const state = { session: { userId: 'owner', token: 'session-owner', generation: 0 }, calls: [],
    response: { ok: true, data: { url: 'https://accounts.google.com/o/oauth2/v2/auth?state=opaque' } }, wait: null };
  const oldFetch = globalThis.fetch; const oldStorage = globalThis.localStorage;
  globalThis.__gmailConnection = state;
  globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
  globalThis.fetch = async (url, options) => {
    state.calls.push({ url, ...options });
    if (state.wait) await state.wait;
    return { ok: state.response.ok, json: async () => state.response };
  };
  t.after(() => { globalThis.fetch = oldFetch; globalThis.localStorage = oldStorage; delete globalThis.__gmailConnection; });
  const cache = dataModule(`export const applicationsCache = {
    getSession:()=>globalThis.__gmailConnection.session,
    isSameSession:session=>Boolean(session && globalThis.__gmailConnection.session?.token===session.token
      && globalThis.__gmailConnection.session?.userId===session.userId && globalThis.__gmailConnection.session?.generation===session.generation)
  };`);
  const source = readFileSync(new URL('../src/features/auth/api/authApi.ts', import.meta.url), 'utf8')
    .replace("from '../../../config/api.config.js'", `from '${dataModule('export const API_ENDPOINTS={AUTH:{GMAIL_CONNECT:"/auth/gmail/connect",GMAIL_RESULT:"/auth/gmail/result"}};')}'`)
    .replace("from '../../applications/cache/applicationsCache.js'", `from '${cache}'`)
    .replace("from '../../ai/aiSettings.js'", `from '${dataModule('export const aiSettings={};')}'`)
    .replace("from '../../profile/api/accountDeletionApi.js'", `from '${dataModule('export const purgeDeletedAccountData=()=>{};')}'`)
    .replace("from '../../saved-jobs/savedJobsCache.js'", `from '${dataModule('export const savedJobsCache={};')}'`) + `\n// fixture ${version++}`;
  const { authApi } = await import(compile(source));
  return { state, storage, authApi };
}

test('Connect Gmail uses an authenticated POST and keeps the application session intact', async t => {
  const { state, storage, authApi } = await setup(t);
  assert.match(await authApi.startGmailConnection(), /^https:\/\/accounts.google.com\//);
  assert.equal(state.calls[0].url, '/auth/gmail/connect');
  assert.equal(state.calls[0].method, 'POST');
  assert.equal(state.calls[0].headers.Authorization, 'Bearer session-owner');
  assert.equal(storage.get('applytrack_token'), 'session-owner');
});

test('cancelled consent returns an inline result without clearing the token or cached user', async t => {
  const { state, storage, authApi } = await setup(t);
  state.response = { ok: true, data: { userId: 'owner', connected: false, message: 'Gmail connection was cancelled.' } };
  assert.equal((await authApi.completeGmailConnection('result')).connected, false);
  assert.equal(state.calls[0].url, '/auth/gmail/result');
  assert.deepEqual(JSON.parse(state.calls[0].body), { code: 'result' });
  assert.equal(storage.get('applytrack_token'), 'session-owner');
  assert.equal(storage.get('applytrack_user'), 'cached-owner');
});

test('result success must belong to the current account and have a valid connection status', async t => {
  const { state, authApi } = await setup(t);
  state.response = { ok: true, data: { userId: 'owner', connected: true, message: 'Ready for Manual Sync' } };
  assert.equal((await authApi.completeGmailConnection('result')).connected, true);
  state.response.data.userId = 'another-owner';
  await assert.rejects(authApi.completeGmailConnection('result'), /another account/);
  state.response = { ok: false, error: 'Expired result' };
  await assert.rejects(authApi.completeGmailConnection('result'), /Expired result/);
});

test('an account switch during initiation cannot navigate using the previous account authorization', async t => {
  const { state, authApi } = await setup(t);
  let release;
  state.wait = new Promise(resolve => { release = resolve; });
  const pending = authApi.startGmailConnection();
  state.session = { userId: 'other', token: 'other-token', generation: 1 };
  release();
  await assert.rejects(pending, /account changed/);
});

test('an account switch during callback cannot apply another account connection result', async t => {
  const { state, authApi } = await setup(t);
  state.response = { ok: true, data: { userId: 'owner', connected: true, message: 'Connected' } };
  let release;
  state.wait = new Promise(resolve => { release = resolve; });
  const pending = authApi.completeGmailConnection('result');
  state.session = { userId: 'other', token: 'other-token', generation: 1 };
  release();
  await assert.rejects(pending, /account changed/);
});

test('signed-out connection attempts and unexpected authorization destinations are rejected', async t => {
  const { state, authApi } = await setup(t);
  state.response.data.url = 'https://unexpected.example/';
  await assert.rejects(authApi.startGmailConnection(), /Invalid Gmail/);
  state.session = null;
  await assert.rejects(authApi.startGmailConnection(), /Sign in/);
  await assert.rejects(authApi.completeGmailConnection('result'), /Sign in/);
});
