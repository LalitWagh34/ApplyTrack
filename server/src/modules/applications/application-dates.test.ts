import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { parseApplicationDate, parseAppliedDate } from './application-dates.js';
import { createApplicationSchema, updateApplicationSchema } from './applications.schemas.js';
import { errorHandler } from '../../utils/errorHandler.js';

test('application date validation preserves offsets and precision while rejecting impossible or timezone-free dates', () => {
  assert.equal(parseApplicationDate('2026-12-15T15:00:00+05:30')?.toISOString(), '2026-12-15T09:30:00.000Z');
  assert.equal(parseApplicationDate('2026-12-15T09:30:12.345Z')?.toISOString(), '2026-12-15T09:30:12.345Z');
  assert.equal(parseApplicationDate('2028-02-29T12:00:00Z')?.toISOString(), '2028-02-29T12:00:00.000Z');
  assert.equal(parseApplicationDate(null), null);
  assert.equal(parseApplicationDate(undefined), undefined);
  for (const value of ['', '2026-12-15', '2026-12-15T15:00:00', '2026-02-30T12:00:00Z', '2026-02-29T12:00:00Z',
    '2026-13-01T12:00:00Z', '2026-12-15T24:00:00Z', '2026-12-15T12:60:00Z', '2026-12-15T12:00:00+24:00', new Date(NaN)]) {
    assert.throws(() => parseApplicationDate(value), error => error instanceof Error && 'statusCode' in error && error.statusCode === 400);
  }
});

test('original applied dates accept historical instants and reject future or invalid values', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  assert.equal(parseAppliedDate('2026-11-15T00:00:00+05:30', now)?.toISOString(), '2026-11-14T18:30:00.000Z');
  assert.equal(parseAppliedDate(undefined, now), undefined);
  assert.throws(() => parseAppliedDate('2026-12-16T00:00:00Z', now), /future/);
  assert.throws(() => parseAppliedDate('2026-02-30T00:00:00Z', now), /valid applied/);
});

test('application API date errors are actionable and invalid dates never reach the write handler', async t => {
  const app = Fastify({ logger: false }); t.after(() => app.close()); app.setErrorHandler(errorHandler);
  let writes = 0;
  const handler = async (request: { body: { stageDueDate?: string | null; appliedDate?: string } }) => {
    const applied = parseAppliedDate(request.body.appliedDate);
    const value = parseApplicationDate(request.body.stageDueDate) || applied;
    writes++;
    return { data: value?.toISOString() ?? null };
  };
  app.post<{ Body: { stageDueDate?: string | null; appliedDate?: string } }>('/applications', { schema: createApplicationSchema }, handler);
  app.patch<{ Body: { stageDueDate?: string | null; appliedDate?: string } }>('/applications/:id', { schema: updateApplicationSchema }, handler);
  const id = '11111111-1111-4111-a111-111111111111';
  for (const method of ['POST', 'PATCH'] as const) {
    for (const stageDueDate of ['2026-02-30T12:00:00Z', '2026-12-15', '2026-12-15T15:00:00', 'garbage', '']) {
      const response = await app.inject({ method, url: method === 'POST' ? '/applications' : `/applications/${id}`,
        payload: { companyName: 'Acme', roleTitle: 'Engineer', stageDueDate } });
      assert.equal(response.statusCode, 400);
      assert.match(response.json().error, /valid .*date and time.*timezone/);
    }
  }
  assert.equal(writes, 0);
  for (const method of ['POST', 'PATCH'] as const) {
    for (const appliedDate of ['2026-02-30T00:00:00Z', '2026-11-15', new Date(Date.now() + 86400000).toISOString()]) {
      const result = await app.inject({ method, url: method === 'POST' ? '/applications' : `/applications/${id}`, payload: { companyName: 'Acme', roleTitle: 'Engineer', appliedDate } });
      assert.equal(result.statusCode, 400);
      assert.equal(writes, 0);
    }
  }
  const response = await app.inject({ method: 'PATCH', url: `/applications/${id}`, payload: { stageDueDate: '2026-12-15T15:00:00+05:30' } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().data, '2026-12-15T09:30:00.000Z');
});
