import assert from 'node:assert/strict';
import test from 'node:test';
import { createJobPreviewService } from './job-preview.service.js';
import { JobPageError, JobPageFailure } from './job-page.transport.js';

test('job preview failures preserve the link; per-owner budgets stop repeated lookups without Redis', async () => {
  let calls = 0;
  const service = createJobPreviewService(async () => { calls++; throw new Error('private transport diagnostic'); });
  await assert.rejects(service.preview('owner', 'http://localhost/job'), /public HTTPS/); assert.equal(calls, 0);
  for (let i = 0; i < 5; i++) { const value = await service.preview('owner', 'https://company.example/job'); assert.equal(value.status, 'unavailable'); assert.equal(value.fields.jobUrl, 'https://company.example/job'); assert.doesNotMatch(value.message, /private transport/); }
  await assert.rejects(service.preview('owner', 'https://company.example/job'), error => error instanceof Error && 'statusCode' in error && error.statusCode === 429);
  assert.equal(calls, 5); await service.preview('another', 'https://company.example/job'); assert.equal(calls, 6);
});
test('preview concurrency is bounded and failures release capacity for later requests', async () => {
  let release: (html: string) => void = () => {};
  const gate = new Promise<string>(resolve => { release = resolve; });
  const service = createJobPreviewService(() => gate);
  const first = service.preview('a', 'https://company.example/1'); const second = service.preview('b', 'https://company.example/2');
  await assert.rejects(service.preview('c', 'https://company.example/3'), /busy/);
  release('<title>Developer</title>'); assert.equal((await first).status, 'partial'); await second;
  assert.equal((await service.preview('c', 'https://company.example/3')).fields.roleTitle, 'Developer');
});

test('lookup failures explain the cause without exposing diagnostics or claiming every site needs sign-in', async () => {
  const cases: Array<[JobPageFailure, RegExp]> = [
    ['timeout', /too long/], ['address', /reached safely/], ['blocked', /restricted this lookup/], ['rate-limit', /limiting requests/],
    ['unavailable', /may have moved/], ['too-large', /too large/], ['format', /readable job page/],
    ['redirect', /kept redirecting/], ['network', /could not be reached/], ['invalid-link', /redirected/]
  ];
  for (const [reason, expected] of cases) {
    const service = createJobPreviewService(async () => { throw new JobPageError('private-host-or-transport-diagnostic', reason); });
    const result = await service.preview('owner', 'https://company.example/job');
    assert.equal(result.status, 'unavailable');
    assert.deepEqual(result.fields, { jobUrl: 'https://company.example/job' });
    assert.match(result.message, expected);
    assert.match(result.message, /link is kept/);
    assert.ok(result.message.length < 120, 'recovery guidance belongs in the UI rather than a long error message');
    assert.doesNotMatch(result.message, /private-host-or-transport-diagnostic/);
    if (reason !== 'blocked') assert.doesNotMatch(result.message, /sign-in/);
  }
});
