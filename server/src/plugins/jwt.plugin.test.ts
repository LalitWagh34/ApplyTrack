import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import Fastify from 'fastify';

test('old JWTs cannot access deleted accounts; deletion-pending accounts can only finish cleanup', async t => {
  let account: { id: string; isArchived: boolean; deletionRequestedAt: Date | null } | null = { id: 'a', isArchived: false, deletionRequestedAt: null };
  let unavailable = false; let reads = 0;
  for (const [specifier, exports] of [
    ['../config/env.js', { env: { JWT_SECRET: 'local-unit-test-signing-secret-only', JWT_EXPIRES_IN: '1h' } }],
    ['@applytrack/database', { prisma: { user: { findUnique: async () => { reads++; if (unavailable) throw new Error('fixture failure'); return account; } } } }]
  ] as Array<[string, unknown]>) {
    const id = require.resolve(specifier); const previous = require.cache[id]; const replacement = new Module(id);
    replacement.filename = id; replacement.loaded = true; replacement.exports = exports; require.cache[id] = replacement;
    t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  }
  const id = require.resolve('./jwt.plugin.js'); const previous = require.cache[id]; Reflect.deleteProperty(require.cache, id);
  t.after(() => { if (previous) require.cache[id] = previous; else Reflect.deleteProperty(require.cache, id); });
  const plugin = (require('./jwt.plugin.js') as typeof import('./jwt.plugin.js')).default;
  const app = Fastify({ logger: false }); await app.register(plugin);
  app.get('/data', { preHandler: [app.authenticate] }, async () => ({ ok: true }));
  app.get('/cleanup', { preHandler: [app.authenticate], config: { allowDuringAccountDeletion: true } }, async () => ({ ok: true }));
  await app.ready(); t.after(() => app.close());
  const headers = { authorization: `Bearer ${app.jwt.sign({ userId: 'a', email: 'a@example.test' })}` };
  assert.equal((await app.inject({ url: '/data', headers })).statusCode, 200);
  account = { id: 'a', isArchived: true, deletionRequestedAt: new Date() };
  assert.equal((await app.inject({ url: '/data', headers })).statusCode, 403);
  assert.equal((await app.inject({ url: '/cleanup', headers })).statusCode, 200);
  account = null;
  const deleted = await app.inject({ url: '/data', headers });
  assert.equal(deleted.statusCode, 401); assert.equal(deleted.json().code, 'ACCOUNT_DELETED');
  unavailable = true;
  assert.equal((await app.inject({ url: '/data', headers })).statusCode, 503);
  const before = reads;
  assert.equal((await app.inject({ url: '/data', headers: { authorization: 'Bearer invalid' } })).statusCode, 401);
  assert.equal(reads, before);
});
