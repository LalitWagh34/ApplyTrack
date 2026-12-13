import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { ApplicationActionError, ApplicationConflictError } from './application-conflict.js';
import { errorHandler } from '../../utils/errorHandler.js';
import { updateStatusSchema } from './applications.schemas.js';

test('application conflicts return an actionable 409 code while invalid versions are rejected', async t => {
  const app = Fastify({ logger: false });
  t.after(() => app.close());
  app.setErrorHandler(errorHandler);
  app.patch('/applications/:id/status', { schema: updateStatusSchema }, async () => { throw new ApplicationConflictError(); });
  app.patch('/completion', async () => { throw new ApplicationActionError('The application stage changed. Refresh to see its current stage.'); });
  const url = '/applications/11111111-1111-4111-a111-111111111111/status';
  for (const expectedVersion of [0, undefined]) {
    const response = await app.inject({ method: 'PATCH', url, payload: { status: 'INTERVIEW', expectedVersion } });
    assert.equal(response.statusCode, 409);
    assert.equal(response.json().code, 'APPLICATION_CONFLICT');
    assert.match(response.json().error, /Review the latest card/);
    assert.equal(response.json().stack, undefined);
  }
  for (const expectedVersion of [-1, 1.5]) {
    const response = await app.inject({ method: 'PATCH', url, payload: { status: 'INTERVIEW', expectedVersion } });
    assert.equal(response.statusCode, 400);
  }
  const response = await app.inject({ method: 'PATCH', url: '/completion', payload: {} });
  assert.equal(response.statusCode, 409);
  assert.match(response.json().error, /stage changed/);
});
