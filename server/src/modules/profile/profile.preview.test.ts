import test, { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';

function fixture(t: TestContext) {
  let writes = 0, providerCalls = 0;
  const mocks: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: { user: { findUnique: async () => ({ encryptedGoogleToken: 'fixture' }), update: async () => { writes++; } } } }],
    ['pdf-parse', async () => ({ text: 'Google experience with React and TypeScript.' })],
    ['../../services/crypto.service.js', { cryptoService: { decrypt: () => 'fixture-refresh-token' } }],
    ['googleapis', { google: { auth: { OAuth2: class { setCredentials() {} } }, oauth2: () => ({ userinfo: { get: async () => { providerCalls++; return { data: { picture: 'https://provider.example/real-photo.png' } }; } } }) } }]
  ];
  for (const [name, exports] of mocks) {
    const id = require.resolve(name), before = require.cache[id]; const item = new Module(id); item.filename = id; item.loaded = true; item.exports = exports; require.cache[id] = item;
    t.after(() => { if (before) require.cache[id] = before; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./profile.service.js'); Reflect.deleteProperty(require.cache, id); t.after(() => { Reflect.deleteProperty(require.cache, id); });
  const { profileService } = require('./profile.service.js') as typeof import('./profile.service.js');
  return { service: profileService, writes: () => writes, providerCalls: () => providerCalls };
}
test('resume extraction returns suggestions without updating a profile or inventing skill matches', async t => {
  const value = fixture(t);
  const preview = await value.service.parseResume('account-a', Buffer.from('%PDF-fixture').toString('base64'), { mode: 'template' });
  assert.deepEqual(preview.preferences.topSkills, ['React', 'TypeScript']); assert.equal(value.writes(), 0);
  await assert.rejects(value.service.parseResume('account-a', Buffer.from('not a PDF').toString('base64'), { mode: 'template' }), /valid PDF/);
  assert.equal(value.writes(), 0);
});
test('login photo retrieves the provider picture and leaves saving to explicit confirmation', async t => {
  const value = fixture(t);
  assert.deepEqual(await value.service.getProviderPhoto('account-a'), { avatarUrl: 'https://provider.example/real-photo.png' });
  assert.equal(value.providerCalls(), 1); assert.equal(value.writes(), 0);
});
