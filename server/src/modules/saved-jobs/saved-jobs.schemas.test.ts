import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarDate, normalizeJobUrl, savedJobCreateSchema, savedJobUpdateSchema } from './saved-jobs.schemas.js';

test('saved job links normalize tracking parameters without erasing job identifiers', () => {
  assert.equal(normalizeJobUrl('https://www.example.test/jobs/123/?utm_source=mail&b=2&a=1#apply'), 'https://example.test/jobs/123?a=1&b=2');
  assert.notEqual(normalizeJobUrl('https://example.test/jobs?id=1'), normalizeJobUrl('https://example.test/jobs?id=2'));
  for (const url of ['javascript:alert(1)', 'https://name:password@example.test/job', 'file:///example']) assert.throws(() => normalizeJobUrl(url));
});
test('saved job validation rejects blank titles, unsafe URLs, invalid dates and extra ownership fields', () => {
  const job = { companyName: 'Example', roleTitle: 'Engineer', createRequestId: '00000000-0000-4000-8000-000000000001' };
  assert.equal(savedJobCreateSchema.safeParse(job).success, true);
  for (const change of [{ companyName: ' ' }, { roleTitle: '' }, { jobUrl: 'javascript:alert(1)' }, { deadline: '2026-02-30' }, { userId: 'someone-else' }, { jobDescription: 'x'.repeat(20001) }]) assert.equal(savedJobCreateSchema.safeParse({ ...job, ...change }).success, false);
  assert.equal(calendarDate.safeParse('2028-02-29').success, true);
  assert.equal(savedJobUpdateSchema.safeParse({ isArchived: false }).success, false);
});
