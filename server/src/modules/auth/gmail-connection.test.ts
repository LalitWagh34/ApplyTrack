import assert from 'node:assert/strict';
import Module from 'node:module';
import test, { TestContext } from 'node:test';
import type Redis from 'ioredis';

const gmailScope = 'https://www.googleapis.com/auth/gmail.readonly';

function setup(t: TestContext) {
  const state = {
    tokens: { access_token: 'access-fixture', refresh_token: 'refresh-fixture' } as { access_token?: string; refresh_token?: string },
    scopes: [gmailScope], refreshScopes: [gmailScope], refreshIdentity: 'google-owner', verified: true,
    identity: 'google-owner', email: 'owner@example.test', now: 0, updates: [] as Record<string, unknown>[], creates: 0,
    updateOwners: [] as Record<string, unknown>[],
    owner: { id: 'owner', googleId: 'google-owner' as string | null, email: 'owner@example.test',
      githubId: null as string | null, encryptedGoogleToken: 'encrypted-old' as string | null,
      fullName: 'Owner', avatarUrl: null, isArchived: false, deletionRequestedAt: null, preferences: {} as Record<string, unknown> },
    conflict: false, accessMarks: 0
  };
  class OAuth2 {
    refresh = false;
    generateAuthUrl(options: Record<string, unknown>) {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      for (const [key, value] of Object.entries(options)) url.searchParams.set(key, Array.isArray(value) ? value.join(' ') : String(value));
      return url.href;
    }
    async getToken() { return { tokens: state.tokens }; }
    setCredentials(tokens: { access_token?: string; refresh_token?: string }) { this.refresh = !tokens.access_token; }
    async getAccessToken() { return { token: 'refreshed-access' }; }
    async getTokenInfo() { return { scopes: this.refresh ? state.refreshScopes : state.scopes }; }
  }
  const stubs: Array<[string, unknown]> = [
    ['googleapis', { google: { auth: { OAuth2 }, oauth2: ({ auth }: { auth: OAuth2 }) => ({ userinfo: {
      get: async () => ({ data: { id: auth.refresh ? state.refreshIdentity : state.identity, email: state.email,
        verified_email: state.verified, name: 'Provider Name' } })
    } }) } }],
    ['@applytrack/database', { prisma: { $executeRaw: async () => { state.accessMarks++; state.owner.preferences.gmailReadAccessVersion = 1; return 1; }, user: {
      findUnique: async ({ where }: { where: { id?: string; googleId?: string; email?: string } }) => {
        if (where.id) return state.owner;
        if (where.googleId) return state.conflict ? { ...state.owner, id: 'another-owner' } : state.owner.googleId === where.googleId ? state.owner : null;
        return where.email === state.owner.email ? state.owner : null;
      },
      findUniqueOrThrow: async () => state.owner,
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => { state.updateOwners.push(where); state.updates.push(data); return state.owner; },
      create: async ({ data }: { data: Record<string, unknown> }) => { state.creates++; state.updates.push(data); return state.owner; }
    } } }],
    ['../../config/env.js', { env: {} }],
    ['../../services/crypto.service.js', { cryptoService: { encrypt: (value: string) => `encrypted:${value}`, decrypt: () => 'old-refresh' } }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier); const previous = require.cache[id]; const replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./auth.service.js'); const previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { authService: service } = require('./auth.service.js') as typeof import('./auth.service.js');
  const values = new Map<string, { value: string; expires: number }>();
  const redis = {
    set: async (key: string, value: string, _ex: string, ttl: number) => { values.set(key, { value, expires: state.now + ttl }); return 'OK'; },
    eval: async (_script: string, _keys: number, key: string) => {
      const stored = values.get(key); values.delete(key);
      return stored && stored.expires > state.now ? stored.value : null;
    }
  } as unknown as Redis;
  return { state, service, redis };
}

test('identity login and deletion URLs request no Gmail scope or offline consent; Gmail connection does', t => {
  const { service } = setup(t);
  for (const purpose of ['sign-in', 'delete'] as const) {
    const params = new URL(service.getGoogleAuthUrl('state-fixture', purpose)).searchParams;
    assert.equal(params.get('scope')?.includes('gmail'), false);
    assert.equal(params.get('access_type'), 'online');
    assert.notEqual(params.get('prompt'), 'consent');
    assert.equal(params.get('state'), 'state-fixture');
  }
  const params = new URL(service.getGoogleAuthUrl('state-fixture', 'gmail-connect')).searchParams;
  assert.ok(params.get('scope')?.split(' ').includes(gmailScope));
  assert.equal(params.get('access_type'), 'offline');
  assert.equal(params.get('prompt'), 'consent');
  assert.equal(params.get('scope')?.includes('gmail.metadata'), false);
});

test('basic sign-in and deletion verification never overwrite stored Gmail credentials', async t => {
  const { service, state } = setup(t);
  await service.handleGoogleCallback('code');
  await service.handleGoogleCallback('code', 'owner');
  assert.equal(state.creates, 0);
  assert.ok(state.updates.every(data => !('encryptedGoogleToken' in data)));
  assert.equal(state.owner.encryptedGoogleToken, 'encrypted-old');
  assert.equal(state.accessMarks, 0);
});

test('sign-in resolves by stable Google identity after a provider email change', async t => {
  const { service, state } = setup(t);
  state.email = 'renamed@example.test';
  assert.equal((await service.handleGoogleCallback('code')).userId, 'owner');
  assert.equal(state.creates, 0);
});

test('verified first-time identity creates no Gmail credential', async t => {
  const { service, state } = setup(t);
  state.owner.googleId = null;
  state.owner.email = 'other@example.test';
  await service.handleGoogleCallback('code');
  assert.equal(state.creates, 1);
  assert.equal('encryptedGoogleToken' in state.updates[0], false);
});

test('explicit connection stores encrypted, refreshed and scope-checked authorization', async t => {
  const { service, state } = setup(t);
  assert.equal((await service.getUserProfile('owner'))?.gmailNeedsReconnect, true);
  await service.connectGmail('code', 'owner');
  assert.equal(state.accessMarks, 1);
  assert.equal((await service.getUserProfile('owner'))?.gmailNeedsReconnect, false);
  assert.equal('gmailReadAccessVersion' in (await service.getUserProfile('owner'))!.preferences, false);
  assert.deepEqual(state.updates, [{ googleId: 'google-owner', encryptedGoogleToken: 'encrypted:refresh-fixture' }]);
  assert.deepEqual(state.updateOwners, [{ id: 'owner', isArchived: false, deletionRequestedAt: null, AND: [{ googleId: 'google-owner' }] }]);
});

test('missing refresh token preserves a usable existing Gmail token without replacing it', async t => {
  const { service, state } = setup(t);
  state.tokens = { access_token: 'access-fixture' };
  await service.connectGmail('code', 'owner');
  assert.deepEqual(state.updates, [{ googleId: 'google-owner' }]);
});

test('first connection without refresh authorization never reports success', async t => {
  const { service, state } = setup(t);
  state.tokens = { access_token: 'access-fixture' };
  state.owner.encryptedGoogleToken = null;
  await assert.rejects(service.connectGmail('code', 'owner'), /future Manual Sync/);
  assert.deepEqual(state.updates, []);
});

test('denied Gmail scopes and unsuitable legacy refresh scopes cannot mark a mailbox connected', async t => {
  const { service, state } = setup(t);
  state.scopes = ['openid'];
  await assert.rejects(service.connectGmail('code', 'owner'), /permission was not granted/);
  state.scopes = ['https://www.googleapis.com/auth/gmail.metadata'];
  await assert.rejects(service.connectGmail('code', 'owner'), /read-only permission/);
  state.scopes = [gmailScope]; state.refreshScopes = ['openid'];
  await assert.rejects(service.connectGmail('code', 'owner'), /does not match/);
  state.refreshScopes = [gmailScope]; state.refreshIdentity = 'other-mailbox';
  await assert.rejects(service.connectGmail('code', 'owner'), /does not match/);
  assert.deepEqual(state.updates, []);
  assert.equal(state.accessMarks, 0);
});

test('a different account, unverified email, or conflicting provider identity cannot change credentials', async t => {
  const { service, state } = setup(t);
  state.identity = 'different-google';
  await assert.rejects(service.connectGmail('code', 'owner'), /already linked/);
  state.identity = 'google-owner'; state.verified = false;
  await assert.rejects(service.connectGmail('code', 'owner'), /verified/);
  await assert.rejects(service.handleGoogleCallback('code'), /verified/);
  state.verified = true; state.conflict = true;
  await assert.rejects(service.connectGmail('code', 'owner'), /another ApplyTrack/);
  assert.deepEqual(state.updates, []);
});

test('GitHub-only accounts must explicitly connect their same verified email without silent account merging', async t => {
  const { service, state } = setup(t);
  state.owner.googleId = null; state.owner.githubId = 'github-owner';
  await assert.rejects(service.handleGoogleCallback('code'), /linked GitHub account/);
  state.email = 'other@example.test';
  await assert.rejects(service.connectGmail('code', 'owner'), /same verified email/);
  state.email = state.owner.email;
  await service.connectGmail('code', 'owner');
  assert.equal(state.creates, 0);
  assert.equal(state.updates.length, 1);
});

test('OAuth purpose and owner survive a single-use context; replay, expiry and wrong providers are rejected', async t => {
  const { service, redis, state } = setup(t);
  const code = await service.createOAuthState(redis, 'google', { purpose: 'gmail-connect', userId: 'owner' });
  assert.deepEqual(await service.consumeOAuthContext(redis, code, 'google'), { provider: 'google', purpose: 'gmail-connect', userId: 'owner' });
  assert.equal(await service.consumeOAuthContext(redis, code, 'google'), null);
  const expired = await service.createOAuthState(redis, 'google', { purpose: 'gmail-connect', userId: 'owner' });
  state.now += 601;
  assert.equal(await service.consumeOAuthContext(redis, expired, 'google'), null);
  const wrongProvider = await service.createOAuthState(redis, 'google', { purpose: 'gmail-connect', userId: 'owner' });
  assert.equal(await service.consumeOAuthContext(redis, wrongProvider, 'github'), null);
  await assert.rejects(service.createOAuthState(redis, 'github', { purpose: 'gmail-connect', userId: 'owner' }), /requires Google/);
});

test('callback result is opaque, short-lived, single-use and readable only by its initiating owner', async t => {
  const { service, redis, state } = setup(t);
  const result = { userId: 'owner', connected: true, message: 'Connected' };
  const code = await service.createGmailConnectionResult(redis, result);
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(await service.consumeGmailConnectionResult(redis, code, 'other'), null);
  const fresh = await service.createGmailConnectionResult(redis, result);
  assert.deepEqual(await service.consumeGmailConnectionResult(redis, fresh, 'owner'), result);
  assert.equal(await service.consumeGmailConnectionResult(redis, fresh, 'owner'), null);
  const expired = await service.createGmailConnectionResult(redis, result);
  state.now += 301;
  assert.equal(await service.consumeGmailConnectionResult(redis, expired, 'owner'), null);
});
