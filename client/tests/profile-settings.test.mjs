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
const config = 'data:text/javascript,export const API_ENDPOINTS = {PROFILE:"/profile",NOTIFICATIONS:"/notifications"};';
const settings = 'data:text/javascript,export const aiSettings = {get:()=>({mode:"template"}),notifyUsageUpdated:()=>{}};';
const { profileApi } = await import(moduleUrl('../src/features/profile/api/profileApi.ts', [["from '../../../config/api.config.js'", `from '${config}'`], ["from '../../ai/aiSettings.js'", `from '${settings}'`], ["from '../../applications/cache/applicationsCache.js'", `from '${cacheUrl}'`]]));
const { notificationsApi } = await import(moduleUrl('../src/features/notifications/api/notificationsApi.ts', [["from '../../../config/api.config.js'", `from '${config}'`]]));
const { compressProfilePhoto } = await import(moduleUrl('../src/features/profile/profilePhoto.ts'));
function globalValue(t, name, value) {
  const old = Object.getOwnPropertyDescriptor(globalThis, name); Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => old ? Object.defineProperty(globalThis, name, old) : Reflect.deleteProperty(globalThis, name));
}
function browser(t) {
  let owner = 'a';
  globalValue(t, 'localStorage', { getItem: () => `fixture.${Buffer.from(JSON.stringify({ userId: owner })).toString('base64url')}.fixture` });
  applicationsCache.clear(); t.after(() => applicationsCache.clear());
  return id => { owner = id; };
}
test('late profile saves and resume previews cannot update a different account', async t => {
  const changeOwner = browser(t); let release;
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { release = resolve; }));
  const pending = profileApi.updateProfile({ fullName: 'Previous account' }); changeOwner('b');
  release(new Response(JSON.stringify({ data: { id: 'a', email: 'a@example.test' } })));
  await assert.rejects(pending, /Account changed/);
  changeOwner('a'); const resume = profileApi.parseResume('fixture', 'fixture.pdf'); changeOwner('b');
  release(new Response(JSON.stringify({ data: { preferences: { targetRole: 'Private previous role' } } })));
  await assert.rejects(resume, /Account changed/);
});
test('failed profile saves preserve validation feedback and provider photos require HTTPS', async t => {
  browser(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('{"error":"Enter your display name."}', { status: 400 }));
  await assert.rejects(profileApi.updateProfile({ fullName: '' }), /Enter your display name/);
  fetch.mock.mockImplementation(async () => new Response('{"data":{"avatarUrl":"javascript:alert(1)"}}'));
  await assert.rejects(profileApi.getProviderPhoto(), /did not return a photo/);
});
function pushBrowser(t) {
  browser(t); let unsubscribed = 0;
  const subscription = { endpoint: 'https://fcm.googleapis.com/wp/fixture', unsubscribe: async () => { unsubscribed++; return true; } };
  const registration = { pushManager: { getSubscription: async () => subscription } };
  globalValue(t, 'window', { PushManager: {}, Notification: {} });
  globalValue(t, 'Notification', { permission: 'granted' });
  globalValue(t, 'navigator', { serviceWorker: { getRegistration: async () => registration } });
  return { subscription, unsubscribed: () => unsubscribed };
}
test('push tests send a JSON body for this device and never turn a failed delivery into success', async t => {
  const fixture = pushBrowser(t);
  const fetch = t.mock.method(globalThis, 'fetch', async url => url.endsWith('/status') ? new Response('{"data":{"subscribed":true}}') : new Response('{"error":"Delivery failed"}', { status: 503 }));
  await assert.rejects(notificationsApi.sendTestPush(), /Delivery failed/);
  assert.deepEqual(JSON.parse(fetch.mock.calls[1].arguments[1].body), { endpoint: fixture.subscription.endpoint });
  assert.equal(fetch.mock.calls.length, 2);
});
test('unsubscribe errors leave the browser subscription intact for a confirmed retry', async t => {
  const fixture = pushBrowser(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 503 }));
  await assert.rejects(notificationsApi.unsubscribe(), /Notification request failed/); assert.equal(fixture.unsubscribed(), 0);
  fetch.mock.mockImplementation(async () => new Response('{}'));
  await notificationsApi.unsubscribe(); assert.equal(fixture.unsubscribed(), 1);
});
test('another account or a disabled server subscription is never shown enabled on this browser', async t => {
  const fixture = pushBrowser(t);
  t.mock.method(globalThis, 'fetch', async () => new Response('{"data":{"subscribed":false}}'));
  assert.equal(await notificationsApi.isSubscribed(), false);
  assert.equal(fixture.unsubscribed(), 1);
});
test('profile photos are cropped to 256 pixels, capped, and object URLs are released', async t => {
  let revoked = false, drawn;
  t.mock.method(URL, 'createObjectURL', () => 'blob:fixture'); t.mock.method(URL, 'revokeObjectURL', () => { revoked = true; });
  globalValue(t, 'Image', class { naturalWidth = 800; naturalHeight = 400; set src(_value) { this.onload(); } });
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: (...args) => { drawn = args; } }), toDataURL: () => 'data:image/webp;base64,AAAA' };
  globalValue(t, 'document', { createElement: () => canvas });
  const result = await compressProfilePhoto(new File(['fixture'], 'photo.png', { type: 'image/png' }));
  assert.equal(result, 'data:image/webp;base64,AAAA'); assert.equal(canvas.width, 256); assert.equal(canvas.height, 256);
  assert.deepEqual(drawn.slice(1), [200, 0, 400, 400, 0, 0, 256, 256]); assert.equal(revoked, true);
  await assert.rejects(compressProfilePhoto(new File(['fixture'], 'image.svg', { type: 'image/svg+xml' })), /PNG, JPEG or WebP/);
});
