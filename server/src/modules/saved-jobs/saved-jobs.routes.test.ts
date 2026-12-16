import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import Fastify from 'fastify';
import { jobAiPreviewSchema } from './job-ai-preview.js';
import { AiError } from '../../services/ai-provider.service.js';

test('wishlist routes require authentication, validate input, scope owners and sanitize failures', async t => {
  const calls: Array<{ method: string; owner: string; args: unknown[] }> = [];
  class SavedJobError extends Error { constructor(message: string, public statusCode: number, public matches: unknown[] = []) { super(message); } }
  let failure: Error | null = null;
  const method = (name: string) => async (owner: string, ...args: unknown[]) => {
    calls.push({ method: name, owner, args }); if (failure) throw failure; return name === 'list' || name === 'export' ? [] : { id: 'fixture' };
  };
  const serviceId = require.resolve('./saved-jobs.service.js'); const previousService = require.cache[serviceId];
  const replacement = new Module(serviceId); replacement.filename = serviceId; replacement.loaded = true;
  replacement.exports = { SavedJobError, savedJobsService: Object.fromEntries(['list', 'export', 'get', 'create', 'update', 'archive', 'apply'].map(name => [name, method(name)])) };
  require.cache[serviceId] = replacement;
  class JobPreviewError extends Error { constructor(message: string, public statusCode: number) { super(message); } }
  const previewId = require.resolve('./job-preview.service.js'); const previousPreview = require.cache[previewId];
  const previewReplacement = new Module(previewId); previewReplacement.filename = previewId; previewReplacement.loaded = true;
  previewReplacement.exports = { JobPreviewError, jobPreviewService: { preview: method('preview') } }; require.cache[previewId] = previewReplacement;
  const aiId = require.resolve('./job-ai-preview.js'); const previousAi = require.cache[aiId];
  const aiReplacement = new Module(aiId); aiReplacement.filename = aiId; aiReplacement.loaded = true;
  aiReplacement.exports = { jobAiPreviewService: { preview: async (owner: string, input: unknown) => { jobAiPreviewSchema.parse(input); return method('ai-preview')(owner, input); } } };
  require.cache[aiId] = aiReplacement;
  t.after(() => { if (previousAi) require.cache[aiId] = previousAi; else Reflect.deleteProperty(require.cache, aiId); });
  t.after(() => { if (previousPreview) require.cache[previewId] = previousPreview; else Reflect.deleteProperty(require.cache, previewId); });
  const routeId = require.resolve('./saved-jobs.routes.js'); const previousRoutes = require.cache[routeId]; Reflect.deleteProperty(require.cache, routeId);
  t.after(() => { if (previousService) require.cache[serviceId] = previousService; else Reflect.deleteProperty(require.cache, serviceId); if (previousRoutes) require.cache[routeId] = previousRoutes; else Reflect.deleteProperty(require.cache, routeId); });
  const { savedJobRoutes } = require('./saved-jobs.routes.js') as typeof import('./saved-jobs.routes.js');
  const app = Fastify({ logger: false });
  app.decorate('authenticate', async (request, reply) => {
    if (request.headers.authorization !== 'Bearer fixture') return reply.status(401).send({ error: 'Sign in' });
    request.user = { userId: 'owner', email: 'owner@example.test' };
  });
  await app.register(savedJobRoutes, { prefix: '/saved' }); t.after(() => app.close());
  const headers = { authorization: 'Bearer fixture' }; const id = 'a2f46e50-28cc-4be9-8c75-605950968502';
  const payload = { companyName: 'Example', roleTitle: 'Engineer', createRequestId: id };
  assert.equal((await app.inject({ method: 'GET', url: '/saved' })).statusCode, 401); assert.equal(calls.length, 0);
  assert.equal((await app.inject({ method: 'POST', url: '/saved/preview', payload: { jobUrl: 'https://company.example/job' } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/saved/preview', headers, payload: { jobUrl: 'https://company.example/job', userId: 'other' } })).statusCode, 400);
  for (const invalid of [{ ...payload, userId: 'other' }, { ...payload, jobUrl: 'javascript:alert(1)' }, { ...payload, deadline: '2026-02-30' }]) {
    assert.equal((await app.inject({ method: 'POST', url: '/saved', headers, payload: invalid })).statusCode, 400);
  }
  assert.equal((await app.inject({ method: 'GET', url: '/saved/not-uuid', headers })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: `/saved/${id}/apply`, headers, payload: { appliedDate: '2026-02-30' } })).statusCode, 400);
  assert.equal(calls.length, 0);
  const preview = await app.inject({ method: 'POST', url: '/saved/preview', headers, payload: { jobUrl: 'https://company.example/job' } });
  assert.equal(preview.statusCode, 200); assert.equal(preview.headers['cache-control'], 'no-store'); assert.deepEqual(calls.pop(), { method: 'preview', owner: 'owner', args: ['https://company.example/job'] });
  failure = new JobPreviewError('Wait a minute', 429);
  assert.equal((await app.inject({ method: 'POST', url: '/saved/preview', headers, payload: { jobUrl: 'https://company.example/job' } })).statusCode, 429);
  calls.pop(); failure = null;
  const created = await app.inject({ method: 'POST', url: '/saved', headers, payload });
  assert.equal(created.statusCode, 200); assert.equal(created.headers['cache-control'], 'no-store'); assert.equal(calls[0]?.owner, 'owner');
  assert.equal((await app.inject({ method: 'GET', url: '/saved/export', headers })).statusCode, 200); assert.equal(calls.at(-1)?.method, 'export');
  await app.inject({ method: 'POST', url: `/saved/${id}/link`, headers, payload: { applicationId: id } });
  assert.deepEqual(calls.at(-1), { method: 'apply', owner: 'owner', args: [id, '', false, id] });
  failure = new SavedJobError('Already saved', 409, [{ id, kind: 'saved' }]);
  const duplicate = await app.inject({ method: 'POST', url: '/saved', headers, payload });
  assert.equal(duplicate.statusCode, 409); assert.equal(duplicate.json().matches[0].id, id);
  failure = new Error('secret database connection string');
  const unavailable = await app.inject({ method: 'GET', url: '/saved', headers });
  assert.equal(unavailable.statusCode, 503); assert.equal(unavailable.body.includes('secret'), false); assert.equal(unavailable.headers['cache-control'], 'no-store');
  failure = null;
  const aiPayload = { text: 'Company: Example. Role: Software Engineer.', consent: true, ai: { mode: 'free' } };
  assert.equal((await app.inject({ method: 'POST', url: '/saved/preview/ai', payload: aiPayload })).statusCode, 401);
  for (const invalid of [{ ...aiPayload, consent: false }, { ...aiPayload, userId: 'other' }, { ...aiPayload, ai: { mode: 'unknown' } }]) {
    assert.equal((await app.inject({ method: 'POST', url: '/saved/preview/ai', headers, payload: invalid })).statusCode, 400);
  }
  const aiPreview = await app.inject({ method: 'POST', url: '/saved/preview/ai', headers, payload: aiPayload });
  assert.equal(aiPreview.statusCode, 200); assert.equal(aiPreview.headers['cache-control'], 'no-store');
  assert.deepEqual(calls.at(-1), { method: 'ai-preview', owner: 'owner', args: [aiPayload] });
  failure = new AiError('AI allowance reached', 429);
  const limitedAi = await app.inject({ method: 'POST', url: '/saved/preview/ai', headers, payload: aiPayload });
  assert.equal(limitedAi.statusCode, 429); assert.match(limitedAi.body, /AI allowance reached/);
});
