import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';

test('profile reads and saves retain Gmail watch and notification state without exposing credentials', async t => {
  let row = {
    id: 'account-a', email: 'a@example.test', fullName: 'Test User', avatarUrl: null,
    googleId: 'google-account', githubId: null, encryptedGoogleToken: 'encrypted-fixture' as string | null,
    googleWatchExpiry: new Date('2030-01-01T00:00:00Z'),
    preferences: { notificationsEnabled: false, targetRole: 'Engineer', gmailRetrieval: { unmatchedIds: ['private-message-id'], reviewResolutions: [{ id: 'ignored-message', action: 'ignore' }] } }
  };
  const store = { user: {
      findUnique: async () => row,
      update: async (args: { data: { fullName?: string; preferences: typeof row.preferences } }) => {
        row = { ...row, ...args.data };
        return row;
      }
    }, $queryRaw: async () => [{ id: row.id }] };
  const stubs: Array<[string, unknown]> = [
    ['@applytrack/database', { prisma: { ...store, $transaction: async (operation: (value: typeof store) => Promise<unknown>) => operation(store) } }],
    ['pdf-parse', () => { throw new Error('Profile reads must not parse a PDF'); }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier);
    const previous = require.cache[id];
    const replacement = new Module(id);
    replacement.filename = id;
    replacement.loaded = true;
    replacement.exports = exports;
    require.cache[id] = replacement;
    t.after(() => {
      if (previous) require.cache[id] = previous;
      else Reflect.deleteProperty(require.cache, id);
    });
  }
  const id = require.resolve('./profile.service.js');
  const previous = require.cache[id];
  Reflect.deleteProperty(require.cache, id);
  t.after(() => {
    if (previous) require.cache[id] = previous;
    else Reflect.deleteProperty(require.cache, id);
  });
  const { profileService } = require('./profile.service.js') as typeof import('./profile.service.js');
  const read = await profileService.getProfile(row.id);
  const saved = await profileService.updateProfile(row.id, { fullName: 'Updated', notificationsEnabled: true });
  for (const profile of [read, saved]) {
    assert.ok(profile);
    assert.equal(profile.hasGoogleLinked, true);
    assert.equal(profile.googleWatchExpiry, row.googleWatchExpiry);
    assert.equal('encryptedGoogleToken' in profile, false);
  }
  assert.equal(read?.preferences.notificationsEnabled, false);
  assert.equal(saved.preferences.notificationsEnabled, true);
  assert.equal('gmailRetrieval' in saved.preferences, false);
  assert.deepEqual(row.preferences.gmailRetrieval.unmatchedIds, ['private-message-id']);
  assert.equal(row.preferences.gmailRetrieval.reviewResolutions[0]?.id, 'ignored-message');
  const completed = await profileService.updateProfile(row.id, { onboardingCompleted: true });
  assert.equal(completed.preferences.onboardingCompleted, true);
  assert.equal((await profileService.getProfile(row.id))?.preferences.onboardingCompleted, true);
  const laterSave = await profileService.updateProfile(row.id, { targetRole: 'Senior Engineer' });
  assert.equal(laterSave.preferences.onboardingCompleted, true);
  assert.equal(laterSave.preferences.notificationsEnabled, true);
  assert.equal('gmailRetrieval' in laterSave.preferences, false);
  assert.deepEqual(row.preferences.gmailRetrieval.unmatchedIds, ['private-message-id']);
  row.encryptedGoogleToken = null;
  assert.equal((await profileService.getProfile(row.id))?.hasGoogleLinked, false);
  assert.equal((await profileService.updateProfile(row.id, {})).hasGoogleLinked, false);
});
