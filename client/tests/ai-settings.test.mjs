import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function moduleUrl(path, replacements = []) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  return `data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext }
  }).outputText).toString('base64')}`;
}
const cacheUrl = moduleUrl('../src/features/applications/cache/applicationsCache.ts');
const { applicationsCache } = await import(cacheUrl);
const settingsUrl = moduleUrl('../src/features/ai/aiSettings.ts', [["from '../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`]]);
const { aiSettings } = await import(settingsUrl);
const configUrl = `data:text/javascript;base64,${Buffer.from("export const API_BASE_URL = '/api/v1'; export const API_ENDPOINTS = { FOLLOWUPS: '/api/v1/followups' };").toString('base64')}`;
const aiRequest = moduleUrl('../src/features/ai/aiRequest.ts');
const { followupsApi } = await import(moduleUrl('../src/features/followups/api/followupsApi.ts', [
  ["from '../../ai/aiRequest.js'", `from '${aiRequest}'`],
  ["from '../../ai/aiSettings.js'", `from '${settingsUrl}'`],
  ["from '../../../config/api.config.js'", `from '${configUrl}'`]
]));
class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
  get length() { return this.values.size; }
  key(index) { return [...this.values.keys()][index] ?? null; }
}
function token(userId) { return `header.${Buffer.from(JSON.stringify({ userId, exp: Date.now() / 1000 + 3600 })).toString('base64url')}.signature`; }
function browser(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  storage.setItem('applytrack_token', token('a'));
  applicationsCache.clear();
  aiSettings.lock();
  t.after(() => {
    aiSettings.lock(); applicationsCache.clear();
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network access'); });
  return storage;
}
const options = { mode: 'byok', provider: 'openai', model: 'fixture-model', apiKey: 'fixture-owned-key' };

test('BYOK memory and account isolation', t => {
  const storage = browser(t);
  aiSettings.set(options);
  assert.deepEqual(aiSettings.get(), options);
  assert.equal(JSON.stringify([...storage.values]).includes(options.apiKey), false);
  storage.setItem('applytrack_token', token('b'));
  assert.notEqual(aiSettings.get().mode, 'byok');
  storage.setItem('applytrack_token', token('a'));
  assert.equal(aiSettings.get().mode, 'template');
  aiSettings.set(options); aiSettings.lock();
  assert.equal(aiSettings.get().mode, 'template');
});

test('vault ciphertext requires the passphrase and cannot be unlocked by another account', async t => {
  const storage = browser(t);
  aiSettings.set(options);
  await aiSettings.saveEncrypted('separate-passphrase-fixture');
  const vaultKey = [...storage.values.keys()].find(key => key.startsWith('applytrack_ai_vault:'));
  const ciphertext = storage.getItem(vaultKey);
  assert.equal(ciphertext.includes(options.apiKey), false);
  assert.equal(ciphertext.includes('separate-passphrase-fixture'), false);
  aiSettings.lock();
  await assert.rejects(aiSettings.unlock('incorrect-passphrase'));
  assert.equal(aiSettings.get().mode, 'template');
  assert.deepEqual(await aiSettings.unlock('separate-passphrase-fixture'), options);
  storage.setItem('applytrack_token', token('b'));
  storage.setItem('applytrack_ai_vault:v1:b', ciphertext);
  await assert.rejects(aiSettings.unlock('separate-passphrase-fixture'));
  storage.setItem('applytrack_token', token('a'));
  aiSettings.forget();
  assert.equal(storage.getItem(vaultKey), null);
  assert.equal(aiSettings.get().mode, 'template');
});

test('an account switch during vault encryption prevents saving the old account key', async t => {
  const storage = browser(t);
  aiSettings.set(options);
  const saving = aiSettings.saveEncrypted('separate-passphrase-fixture');
  storage.setItem('applytrack_token', token('b'));
  await assert.rejects(saving, /Account changed/);
  assert.equal([...storage.values.keys()].some(key => key.startsWith('applytrack_ai_vault:')), false);
});

test('duplicate draft requests share one call and provider failures never retry using the shared key', async t => {
  browser(t);
  aiSettings.set(options);
  let calls = 0;
  let finish = () => {};
  const pending = new Promise(resolve => { finish = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls++;
    assert.deepEqual(JSON.parse(init.body).ai, options);
    await pending;
    return new Response(JSON.stringify({ error: 'Provider rejected the key.' }), { status: 502 });
  });
  const first = followupsApi.generateDraft('application-a');
  const second = followupsApi.generateDraft('application-a');
  assert.equal(first, second);
  const failures = Promise.all([assert.rejects(first, /Provider rejected/), assert.rejects(second, /Provider rejected/)]);
  finish();
  await failures;
  assert.equal(calls, 1);
  assert.equal(aiSettings.get().mode, 'byok');
});
