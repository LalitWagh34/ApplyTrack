import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import type Redis from 'ioredis';

test('deletion proofs are short-lived, owner-bound and single-use; wrong-provider identities cannot update accounts', async t => {
  let identity = 'wrong-google'; let updates = 0; let upserts = 0;
  const account = { id: 'owner', email: 'owner@example.test', googleId: 'owner-google', githubId: null, fullName: 'Owner', avatarUrl: null };
  for (const [specifier, exports] of [
    ['googleapis', { google: { auth: { OAuth2: class { async getToken() { return { tokens: { refresh_token: 'fixture-token' } }; } setCredentials() {} } },
      oauth2: () => ({ userinfo: { get: async () => ({ data: { id: identity, email: 'changed@example.test', verified_email: true, name: 'Provider Name', picture: 'https://provider.example/photo' } }) } }) } }],
    ['@applytrack/database', { prisma: { user: {
      findUnique: async (args: { where: { id?: string; googleId?: string; email?: string } }) => args.where.id ? account : null,
      findUniqueOrThrow: async () => account,
      update: async (args: { where: { id: string } }) => { assert.equal(args.where.id, 'owner'); updates++; return account; },
      create: async (args: { data: Record<string, unknown> }) => {
        assert.equal(args.data.fullName, 'Provider Name');
        assert.equal('encryptedGoogleToken' in args.data, false); upserts++; return account;
      }
    } } }],
    ['../../config/env.js', { env: {} }],
    ['../../services/crypto.service.js', { cryptoService: { encrypt: () => 'encrypted-fixture' } }]
  ] as Array<[string, unknown]>) {
    const id = require.resolve(specifier); const previous = require.cache[id]; const replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./auth.service.js'); const previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { authService } = require('./auth.service.js') as typeof import('./auth.service.js');
  const values = new Map<string, string>();
  const redis = {
    set: async (key: string, value: string, ...flags: unknown[]) => {
      if (key.startsWith('auth:delete-proof:') || key.startsWith('auth:exchange:')) assert.deepEqual(flags, ['EX',300,'NX']);
      values.set(key, value); return 'OK';
    },
    eval: async (_script: string, _keys: number, key: string, owner?: string) => {
      const value = values.get(key);
      if (owner !== undefined) { if (value !== owner) return 0; values.delete(key); return 1; }
      values.delete(key); return value || null;
    }
  } as unknown as Redis;
  const proof = await authService.createDeletionProof(redis, 'owner');
  const exchangeCode = await authService.createAuthExchangeCode(redis, { userId: 'owner', email: account.email });
  assert.equal((await authService.consumeAuthExchangeCode(redis, exchangeCode))?.userId, 'owner');
  assert.equal(await authService.consumeAuthExchangeCode(redis, exchangeCode), null);
  assert.equal(await authService.consumeDeletionProof(redis, proof, 'someone-else'), false);
  assert.equal(await authService.consumeDeletionProof(redis, proof, 'owner'), true);
  assert.equal(await authService.consumeDeletionProof(redis, proof, 'owner'), false);
  const state = await authService.createOAuthState(redis, 'google', { purpose: 'delete', userId: 'owner' });
  assert.deepEqual(await authService.consumeOAuthContext(redis, state, 'google'), { provider: 'google', purpose: 'delete', userId: 'owner' });
  await assert.rejects(authService.handleGoogleCallback('fixture-code', 'owner'), /already linked/);
  assert.equal(updates, 0); assert.equal(upserts, 0);
  identity = 'owner-google';
  assert.equal((await authService.handleGoogleCallback('fixture-code', 'owner')).userId, 'owner');
  assert.equal(updates, 0); assert.equal(upserts, 0);
  await authService.handleGoogleCallback('fixture-code');
  assert.equal(upserts, 1);
});
