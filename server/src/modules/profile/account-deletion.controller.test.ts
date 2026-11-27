import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

test('account deletion requires the authenticated owner, exact confirmation and a single-use proof', async t => {
  let proofs = 0;
  let deletions = 0;
  let proofAvailable = true;
  const stubs: Array<[string, unknown]> = [
    ['./profile.service.js', { profileService: {} }],
    ['../../services/ai-provider.service.js', { AiError: class extends Error {} }],
    ['../auth/auth.service.js', { authService: {
      getUserProfile: async () => ({ id: 'owner', email: 'owner@example.test' }),
      consumeDeletionProof: async (_redis: unknown, proof: string, owner: string) => {
        proofs++;
        assert.equal(proof, 'fixture-proof');
        assert.equal(owner, 'owner');
        const accepted = proofAvailable;
        proofAvailable = false;
        return accepted;
      }
    } }],
    ['./account-deletion.service.js', {
      AccountDeletionError: class extends Error {},
      deleteConfirmedAccount: async (owner: string) => {
        assert.equal(owner, 'owner');
        deletions++;
        return { deleted: true, providerCleanupIncomplete: false };
      }
    }]
  ];
  for (const [specifier, exports] of stubs) {
    const id = require.resolve(specifier);
    const previous = require.cache[id];
    const replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports;
    require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./profile.controller.js');
  const previous = require.cache[id];
  Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const { profileController } = require('./profile.controller.js') as typeof import('./profile.controller.js');
  const app = Fastify({ logger: false });
  app.decorate('redis', {} as FastifyInstance['redis']);
  let verified = true;
  app.delete<{ Body: { userId?: string; email?: string; confirmation?: string } }>('/account', {
    preHandler: async request => {
      request.user = { userId: 'owner', email: 'owner@example.test', ...(verified && { deletionProof: 'fixture-proof' }) };
    }
  }, profileController.deleteAccount.bind(profileController));
  t.after(() => app.close());
  const body = { userId: 'owner', email: 'owner@example.test', confirmation: 'DELETE' };
  for (const payload of [
    { ...body, confirmation: 'delete' }, { ...body, email: 'another@example.test' },
    { ...body, userId: 'another-owner' }, { ...body, unexpected: true }
  ]) {
    assert.equal((await app.inject({ method: 'DELETE', url: '/account', payload })).statusCode, 400);
  }
  assert.equal(proofs, 0); assert.equal(deletions, 0);
  verified = false;
  assert.equal((await app.inject({ method: 'DELETE', url: '/account', payload: body })).statusCode, 403);
  assert.equal(proofs, 0); assert.equal(deletions, 0);
  verified = true;
  const response = await app.inject({ method: 'DELETE', url: '/account', payload: body });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.json().data.deleted, true);
  assert.equal((await app.inject({ method: 'DELETE', url: '/account', payload: body })).statusCode, 403);
  assert.equal(proofs, 2); assert.equal(deletions, 1);
});
