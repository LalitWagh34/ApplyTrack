import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Exercise the actual browser modules offline without installing a DOM/test
// framework or writing generated test bundles into the source tree.
function moduleUrl(relativePath, replacements = []) {
  let source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext }
  }).outputText;
  return `data:text/javascript;base64,${Buffer.from(output).toString('base64')}`;
}

const cacheUrl = moduleUrl('../src/features/applications/cache/applicationsCache.ts');
const { createApplicationsCache, applicationsCache, getCacheUserId } = await import(cacheUrl);
const configUrl = `data:text/javascript;base64,${Buffer.from(`export const API_ENDPOINTS = {
  APPLICATIONS: '/api/v1/applications',
  PROFILE: '/api/v1/profile',
  AUTH: { ME: '/api/v1/auth/me', LOGOUT: '/api/v1/auth/logout', EXCHANGE: '/api/v1/auth/exchange' }
};`).toString('base64')}`;
const { applicationsApi } = await import(moduleUrl('../src/features/applications/api/applicationsApi.ts', [
  ["from '../cache/applicationsCache.js'", `from '${cacheUrl}'`],
  ["from '../../../config/api.config.js'", `from '${configUrl}'`]
]));
const aiSettingsUrl = moduleUrl('../src/features/ai/aiSettings.ts', [["from '../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`]]);
const deletionUrl = moduleUrl('../src/features/profile/api/accountDeletionApi.ts', [
  ["from '../../../config/api.config.js'", `from '${configUrl}'`],
  ["from '../../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`],
  ["from '../../ai/aiSettings.js'", `from '${aiSettingsUrl}'`]
]);
const { accountDeletionApi } = await import(deletionUrl);
const { authApi, getCachedSessionUser } = await import(moduleUrl('../src/features/auth/api/authApi.ts', [
  ["from '../../profile/api/accountDeletionApi.js'", `from '${deletionUrl}'`],
  ["from '../../ai/aiSettings.js'", `from '${moduleUrl('../src/features/ai/aiSettings.ts', [["from '../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`]])}'`],
  ["from '../../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`],
  ["from '../../../config/api.config.js'", `from '${configUrl}'`]
]));

class MemoryStorage {
  values = new Map();
  get length() { return this.values.size; }
  key(index) { return [...this.values.keys()][index] ?? null; }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

function token(userId, exp = Math.floor(Date.now() / 1000) + 3600) {
  return `header.${Buffer.from(JSON.stringify({ userId, exp })).toString('base64url')}.signature`;
}

function application(id, changes = {}) {
  return {
    id, companyName: `Company ${id}`, roleTitle: 'Developer', status: 'APPLIED', priority: 'MEDIUM',
    appliedDate: '2026-11-01T00:00:00.000Z', followUpCount: 0, hasReply: false, ...changes
  };
}

function list(...applications) { return { applications, totalCount: applications.length }; }
function response(data, status = 200) { return new Response(JSON.stringify({ data }), { status }); }
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function browser(t, userId = 'account-a') {
  const storage = new MemoryStorage();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => {
    applicationsCache.clear();
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  storage.setItem('applytrack_token', token(userId));
  storage.setItem('applytrack_user', JSON.stringify({ id: userId, email: `${userId}@example.test` }));
  applicationsCache.clear();
  // Every test replaces fetch. Unexpected requests fail instead of reaching a network.
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected fetch'); });
  return storage;
}

test('automatic sync coalesces requests and cooldown responses leave the cached list revision intact', async t => {
  browser(t);
  const session = applicationsCache.getSession();
  applicationsCache.write(session, list(application('a')));
  let calls = 0;
  const gate = deferred();
  t.mock.method(globalThis, 'fetch', async url => {
    calls++;
    assert.ok(String(url).endsWith('/sync-gmail/auto'));
    return gate.promise;
  });
  const first = applicationsApi.syncGmail('auto');
  const second = applicationsApi.syncGmail('auto');
  assert.equal(first, second);
  gate.resolve(response({ skipped: true, reason: 'cooldown', syncedCount: 0, message: 'Recently synced', completedAt: null }));
  assert.equal((await first).skipped, true);
  assert.equal(calls, 1);
  assert.equal(applicationsCache.isCurrent(session), true);
});

test('manual sync already in progress is informational and preserves the current application cache', async t => {
  browser(t);
  const session = applicationsCache.getSession();
  applicationsCache.write(session, list(application('a')));
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    calls++;
    assert.ok(String(url).endsWith('/sync-gmail'));
    return response({ skipped: true, reason: 'busy', syncedCount: 0, message: 'Gmail sync is already running.', completedAt: null });
  });
  const result = await applicationsApi.syncGmail('manual');
  assert.equal(result.reason, 'busy');
  assert.equal(result.skipped, true);
  assert.equal(calls, 1);
  assert.equal(applicationsCache.isCurrent(session), true);
  assert.equal(applicationsCache.read().applications[0].id, 'a');
});

test('a deleted-account response clears its saved AI vault and sync hints while retaining other accounts vaults', async t => {
  const storage = browser(t);
  storage.setItem('applytrack_ai_vault:v1:account-a', 'encrypted-fixture');
  storage.setItem('applytrack_ai_vault:v1:account-b', 'other-encrypted-fixture');
  storage.setItem('applytrack_gmail_auto_after_account-a', '123');
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ code: 'ACCOUNT_DELETED' }), { status: 401 }));
  assert.equal(await authApi.getMe(), null);
  assert.equal(storage.getItem('applytrack_ai_vault:v1:account-a'), null);
  assert.equal(storage.getItem('applytrack_gmail_auto_after_account-a'), null);
  assert.equal(storage.getItem('applytrack_ai_vault:v1:account-b'), 'other-encrypted-fixture');
  assert.equal(storage.getItem('applytrack_token'), null);
});

test('an account switch while parsing a deletion response cannot clear the new account', async t => {
  const storage = browser(t);
  const body = deferred();
  t.mock.method(globalThis, 'fetch', async () => ({ status: 401, json: () => body.promise }));
  const pending = authApi.getMe();
  await Promise.resolve(); await Promise.resolve();
  const nextToken = token('account-b'); storage.setItem('applytrack_token', nextToken);
  body.resolve({ code: 'ACCOUNT_DELETED' });
  await pending;
  assert.equal(storage.getItem('applytrack_token'), nextToken);
});

test('finishing deletion from an old session never signs out a newly selected account', async t => {
  const storage = browser(t);
  const gate = deferred();
  t.mock.method(globalThis, 'fetch', async () => gate.promise);
  const pending = accountDeletionApi.deleteAccount('account-a', 'account-a@example.test', 'DELETE');
  const nextToken = token('account-b'); storage.setItem('applytrack_token', nextToken);
  gate.resolve(response({ deleted: true, providerCleanupIncomplete: false }));
  await assert.rejects(pending, /previous account was deleted/);
  assert.equal(storage.getItem('applytrack_token'), nextToken);
});

test('a sync response from the old account cannot invalidate the new account cache', async t => {
  const storage = browser(t);
  const gate = deferred();
  t.mock.method(globalThis, 'fetch', async () => gate.promise);
  const pending = applicationsApi.syncGmail();
  storage.setItem('applytrack_token', token('account-b'));
  const session = applicationsCache.getSession();
  applicationsCache.write(session, list(application('b')));
  gate.resolve(response({ skipped: false, syncedCount: 1, message: 'Synced', completedAt: '2026-11-27T00:00:00Z' }));
  await assert.rejects(pending, /Account changed/);
  assert.equal(applicationsCache.isCurrent(session), true);
});

test('cache separates two accounts and never reads the legacy shared snapshot', () => {
  const storage = new MemoryStorage();
  const cache = createApplicationsCache(() => storage);
  storage.setItem('applytrack_applications', JSON.stringify([application('legacy')]));
  storage.setItem('applytrack_token', token('account-a'));
  cache.write(cache.getSession(), list(application('a')));
  storage.setItem('applytrack_token', token('account-b'));
  assert.equal(cache.read(), null);
  cache.write(cache.getSession(), list(application('b')));
  assert.equal(cache.read().applications[0].id, 'b');
  storage.setItem('applytrack_token', token('account-a'));
  assert.equal(cache.read().applications[0].id, 'a');
  cache.clear();
  assert.deepEqual([...storage.values.keys()], ['applytrack_token']);
});

test('corrupt, malformed, wrongly owned, and expired cached data is ignored', () => {
  const storage = new MemoryStorage();
  const cache = createApplicationsCache(() => storage);
  storage.setItem('applytrack_token', token('account-a'));
  const session = cache.getSession();
  cache.write(session, list(application('a')));
  const key = [...storage.values.keys()].find(key => key.startsWith('applytrack_applications:'));
  for (const value of ['{', 'null', JSON.stringify({ version: 1, userId: 'account-b', data: list(application('b')) }),
    JSON.stringify({ version: 1, userId: 'account-a', data: list({ id: 'incomplete' }) })]) {
    storage.setItem(key, value);
    assert.equal(cache.read(), null);
  }
  assert.equal(getCacheUserId(token('account-a', 1)), null);
  assert.equal(getCacheUserId('broken-token'), null);
});

test('an old list cannot overwrite a successful edit or restore a logged-out snapshot', () => {
  const storage = new MemoryStorage();
  const cache = createApplicationsCache(() => storage);
  storage.setItem('applytrack_token', token('account-a'));
  const original = cache.getSession();
  cache.write(original, list(application('a')));
  cache.upsert(original, application('a', { status: 'INTERVIEW' }));
  assert.equal(cache.write(original, list(application('a'))), false);
  assert.equal(cache.read().applications[0].status, 'INTERVIEW');
  const beforeLogout = cache.getSession();
  cache.clear();
  assert.equal(cache.write(beforeLogout, list(application('a'))), false);
  assert.equal(cache.read(), null);
});

test('unavailable browser storage degrades to no cache', () => {
  const cache = createApplicationsCache(() => { throw new Error('Storage blocked'); });
  assert.equal(cache.getSession(), null);
  assert.equal(cache.read(), null);
  assert.equal(cache.write(null, list(application('a'))), false);
  assert.doesNotThrow(() => cache.clear());
});

test('list fetches fresh server data, coalesces concurrent requests, and saves a reload snapshot', async t => {
  const storage = browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('old')));
  const network = deferred();
  const fetch = t.mock.method(globalThis, 'fetch', () => network.promise);
  const first = applicationsApi.list();
  const second = applicationsApi.list();
  assert.equal(first, second);
  network.resolve(response(list(application('fresh'))));
  assert.equal((await first).applications[0].id, 'fresh');
  assert.equal(fetch.mock.callCount(), 1);
  const reloaded = createApplicationsCache(() => storage);
  assert.equal(reloaded.read().applications[0].id, 'fresh');
});

test('offline fallback applies filters and never falls back across accounts', async t => {
  const storage = browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(
    application('a', { status: 'INTERVIEW', notes: 'typescript' }), application('b')
  ));
  assert.equal((await applicationsApi.list({ status: 'INTERVIEW', search: 'TypeScript' })).totalCount, 1);
  storage.setItem('applytrack_token', token('account-b'));
  await assert.rejects(applicationsApi.list(), /Unexpected fetch/);
});

test('401 and 403 responses are not replaced with a cached success', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a')));
  for (const status of [401, 403]) {
    t.mock.method(globalThis, 'fetch', async () => response(null, status));
    await assert.rejects(applicationsApi.list(), /Unable to load applications/);
  }
});

test('switching accounts during a request cannot display or cache its old response', async t => {
  const storage = browser(t);
  const network = deferred();
  t.mock.method(globalThis, 'fetch', () => network.promise);
  const request = applicationsApi.list();
  storage.setItem('applytrack_token', token('account-b'));
  network.resolve(response(list(application('private-a'))));
  await assert.rejects(request, /Account changed/);
  assert.equal(applicationsCache.read(), null);
});

test('successful creates and edits persist; failed edits and archives leave the snapshot intact', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a')));
  t.mock.method(globalThis, 'fetch', async () => response(application('b')));
  await applicationsApi.create({ companyName: 'Company b', roleTitle: 'Developer' });
  assert.equal(applicationsCache.read().totalCount, 2);
  t.mock.method(globalThis, 'fetch', async () => response(application('a', { status: 'OFFER' })));
  await applicationsApi.updateStatus('a', 'OFFER');
  assert.equal(applicationsCache.read().applications.find(item => item.id === 'a').status, 'OFFER');
  t.mock.method(globalThis, 'fetch', async () => response(null, 500));
  await assert.rejects(applicationsApi.update('a', { notes: 'Failed change' }));
  await assert.rejects(applicationsApi.archive('b'));
  assert.equal(applicationsCache.read().totalCount, 2);
  assert.equal(applicationsCache.read().applications.find(item => item.id === 'a').notes, undefined);
  t.mock.method(globalThis, 'fetch', async () => response({ archived: true }));
  await applicationsApi.archive('b');
  assert.equal(applicationsCache.read().totalCount, 1);
});

test('an older network list cannot undo an edit that completed while it was loading', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a')));
  const network = deferred();
  t.mock.method(globalThis, 'fetch', () => network.promise);
  const oldRequest = applicationsApi.list();
  t.mock.method(globalThis, 'fetch', async () => response(application('a', { status: 'OFFER' })));
  await applicationsApi.updateStatus('a', 'OFFER');
  network.resolve(response(list(application('a'))));
  await assert.rejects(oldRequest, /Applications changed/);
  assert.equal(applicationsCache.read().applications[0].status, 'OFFER');
});

test('sync invalidates pending lists and the subsequent refresh persists new Gmail applications', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('old')));
  const network = deferred();
  t.mock.method(globalThis, 'fetch', () => network.promise);
  const oldRequest = applicationsApi.list();
  t.mock.method(globalThis, 'fetch', async () => response({ syncedCount: 1, message: 'Synced', completedAt: '2026-11-26' }));
  await applicationsApi.syncGmail();
  t.mock.method(globalThis, 'fetch', async () => response(list(application('old'), application('gmail'))));
  await applicationsApi.list();
  network.resolve(response(list(application('old'))));
  await assert.rejects(oldRequest, /Applications changed/);
  assert.equal(applicationsCache.read().totalCount, 2);
});

test('quota errors do not discard fresh applications or a successful user response', async t => {
  const storage = browser(t);
  storage.setItem = () => { throw new Error('Quota exceeded'); };
  t.mock.method(globalThis, 'fetch', async () => response(list(application('fresh'))));
  assert.equal((await applicationsApi.list()).applications[0].id, 'fresh');
  t.mock.method(globalThis, 'fetch', async () => response({ id: 'account-a', email: 'a@example.test' }));
  assert.equal((await authApi.getMe()).id, 'account-a');
});

test('logout clears every account cache immediately and late responses cannot repopulate it', async t => {
  const storage = browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a')));
  storage.setItem('applytrack_token', token('account-b'));
  applicationsCache.write(applicationsCache.getSession(), list(application('b')));
  const pendingUser = deferred();
  t.mock.method(globalThis, 'fetch', () => pendingUser.promise);
  const profile = authApi.getMe();
  const logoutResponse = deferred();
  t.mock.method(globalThis, 'fetch', () => logoutResponse.promise);
  const logout = authApi.logout();
  assert.equal(storage.getItem('applytrack_token'), null);
  assert.equal(storage.getItem('applytrack_user'), null);
  assert.ok([...storage.values.keys()].every(key => !key.startsWith('applytrack_applications')));
  pendingUser.resolve(response({ id: 'account-b', email: 'b@example.test' }));
  assert.equal(await profile, null);
  assert.equal(getCachedSessionUser(), null);
  assert.equal(storage.getItem('applytrack_user'), null);
  logoutResponse.resolve(response({ loggedOut: true }));
  await logout;
});

test('batch archive updates the snapshot only after a successful response', async t => {
  browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a'), application('b'), application('c')));
  t.mock.method(globalThis, 'fetch', async () => response(null, 500));
  await assert.rejects(applicationsApi.batchArchive(['a', 'b']));
  assert.equal(applicationsCache.read().totalCount, 3);
  t.mock.method(globalThis, 'fetch', async () => response({ count: 2 }));
  await applicationsApi.batchArchive(['a', 'b']);
  assert.deepEqual(applicationsCache.read(), list(application('c')));
});

test('an edit response from the previous account cannot alter the current account cache', async t => {
  const storage = browser(t);
  applicationsCache.write(applicationsCache.getSession(), list(application('a')));
  const network = deferred();
  t.mock.method(globalThis, 'fetch', () => network.promise);
  const editing = applicationsApi.update('a', { notes: 'Private A' });
  storage.setItem('applytrack_token', token('account-b'));
  applicationsCache.write(applicationsCache.getSession(), list(application('b')));
  network.resolve(response(application('a', { notes: 'Private A' })));
  await editing;
  assert.deepEqual(applicationsCache.read(), list(application('b')));
});

test('a delayed 401 from a previous account cannot clear a new account session', async t => {
  const storage = browser(t);
  const network = deferred();
  t.mock.method(globalThis, 'fetch', () => network.promise);
  const profile = authApi.getMe();
  const currentToken = token('account-b');
  storage.setItem('applytrack_token', currentToken);
  storage.setItem('applytrack_user', JSON.stringify({ id: 'account-b', email: 'b@example.test' }));
  applicationsCache.write(applicationsCache.getSession(), list(application('b')));
  network.resolve(response(null, 401));
  assert.equal(await profile, null);
  assert.equal(storage.getItem('applytrack_token'), currentToken);
  assert.equal(getCachedSessionUser().id, 'account-b');
  assert.equal(applicationsCache.read().applications[0].id, 'b');
});

test('simultaneous profile refreshes share one request and later refreshes stay fresh', async t => {
  browser(t);
  const network = deferred();
  const fetch = t.mock.method(globalThis, 'fetch', () => network.promise);
  const first = authApi.getMe();
  const second = authApi.getMe();
  assert.equal(first, second);
  assert.equal(fetch.mock.callCount(), 1);
  network.resolve(response({ id: 'account-a', email: 'a@example.test', fullName: 'First' }));
  assert.equal((await first).fullName, 'First');
  assert.equal((await second).fullName, 'First');
  const next = t.mock.method(globalThis, 'fetch', async () => response({ id: 'account-a', email: 'a@example.test', fullName: 'Updated' }));
  assert.equal((await authApi.getMe()).fullName, 'Updated');
  assert.equal(next.mock.callCount(), 1);
});

test('a failed profile refresh releases the shared request for the next attempt', async t => {
  browser(t);
  // An unavailable backend keeps the current cached identity.
  assert.equal((await authApi.getMe()).id, 'account-a');
  const fetch = t.mock.method(globalThis, 'fetch', async () => response({ id: 'account-a', email: 'a@example.test', fullName: 'Recovered' }));
  assert.equal((await authApi.getMe()).fullName, 'Recovered');
  assert.equal(fetch.mock.callCount(), 1);
});

test('an old account request finishing does not clear a new account pending refresh', async t => {
  const storage = browser(t);
  const oldNetwork = deferred();
  t.mock.method(globalThis, 'fetch', () => oldNetwork.promise);
  const oldProfile = authApi.getMe();
  storage.setItem('applytrack_token', token('account-b'));
  const newNetwork = deferred();
  const fetch = t.mock.method(globalThis, 'fetch', () => newNetwork.promise);
  const newProfile = authApi.getMe();
  oldNetwork.resolve(response(null, 401));
  assert.equal(await oldProfile, null);
  assert.equal(authApi.getMe(), newProfile);
  assert.equal(fetch.mock.callCount(), 1);
  newNetwork.resolve(response({ id: 'account-b', email: 'b@example.test' }));
  assert.equal((await newProfile).id, 'account-b');
});
