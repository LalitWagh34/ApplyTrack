import assert from 'node:assert/strict';
import test from 'node:test';
import { createJobAiPreviewService, validateJobAiOutput } from './job-ai-preview.js';
import { AiError } from '../../services/ai-provider.service.js';

const text = 'Acme Labs is hiring a Software Engineer. Location: Pune. Salary: INR 1000000–1500000. Apply by December 31, 2027. Build reliable services with our team.';
const output = { multipleJobs: false,
  companyName: { value: 'Acme Labs', evidence: 'Acme Labs is hiring' },
  roleTitle: { value: 'Software Engineer', evidence: 'hiring a Software Engineer' },
  location: { value: 'Pune', evidence: 'Location: Pune' },
  salaryRange: { value: 'INR 1000000–1500000', evidence: 'Salary: INR 1000000–1500000' },
  deadline: { value: '2027-12-31', evidence: 'Apply by December 31, 2027' }
};
const input = { text, consent: true, ai: { mode: 'free' } };

test('AI suggestions require exact evidence and preserve the original posting as the description', () => {
  const result = validateJobAiOutput(output, text);
  assert.equal(result.status, 'extracted'); assert.equal(result.source, 'ai-text');
  assert.deepEqual(result.fields, { companyName: 'Acme Labs', roleTitle: 'Software Engineer', location: 'Pune', salaryRange: 'INR 1000000–1500000', deadline: '2027-12-31', jobDescription: text });
  const invented = validateJobAiOutput({ ...output, companyName: { value: 'Invented Company', evidence: 'Acme Labs is hiring' },
    location: { value: 'London', evidence: 'Location: London' }, salaryRange: { value: 'INR 9999999', evidence: 'Salary: INR 1000000–1500000' } }, text);
  assert.equal(invented.fields.companyName, undefined); assert.equal(invented.fields.location, undefined); assert.equal(invented.fields.salaryRange, undefined);
  assert.equal('jobUrl' in invented.fields, false); assert.equal('notes' in invented.fields, false);
});

test('deadline and salary suggestions cannot repurpose posting dates, ambiguous dates or experience', () => {
  const source = 'Posted December 31, 2027. Apply by 12/10/2027. Experience: 3 years. Deadline: 31 December 2028.';
  for (const candidate of [
    { value: '2027-12-31', evidence: 'Posted December 31, 2027' },
    { value: '2027-12-10', evidence: 'Apply by 12/10/2027' },
    { value: '2028-02-30', evidence: 'Deadline: 31 December 2028' }
  ]) assert.equal(validateJobAiOutput({ multipleJobs: false, deadline: candidate }, source).fields.deadline, undefined);
  assert.equal(validateJobAiOutput({ multipleJobs: false, salaryRange: { value: '3 years', evidence: 'Experience: 3 years' } }, source).fields.salaryRange, undefined);
  assert.equal(validateJobAiOutput({ multipleJobs: false, deadline: { value: '2028-12-31', evidence: 'Deadline: 31 December 2028' } }, source).fields.deadline, '2028-12-31');
});

test('malformed model output and multiple postings never become saveable inferred fields', () => {
  for (const value of [null, 'not an object', { multipleJobs: false, userId: 'other' }, { multipleJobs: false, companyName: { value: 'Acme', evidence: '' } }]) {
    assert.throws(() => validateJobAiOutput(value, text), error => error instanceof AiError && error.statusCode === 502);
  }
  assert.throws(() => validateJobAiOutput({ multipleJobs: true }, text), /several jobs/);
});

test('AI runs only with consent and an AI mode; prompts exclude settings and bounded text keeps Unicode intact', async () => {
  let calls = 0;
  const service = createJobAiPreviewService(async (owner, ai, system, prompt, maxTokens) => {
    calls++; assert.equal(owner, 'owner'); assert.equal(ai?.mode, 'byok');
    assert.ok(Buffer.byteLength(system + prompt, 'utf8') < 20000); assert.ok(maxTokens && maxTokens <= 1200);
    assert.doesNotMatch(prompt, /fixture-provider-key|\uFFFD/); assert.match(system, /untrusted data/);
    return { multipleJobs: false };
  });
  await assert.rejects(service.preview('owner', { ...input, consent: false }));
  await assert.rejects(service.preview('owner', { ...input, ai: { mode: 'template' } }), /local extractor/);
  await assert.rejects(service.preview('owner', { ...input, userId: 'other' }));
  assert.equal(calls, 0);
  const long = 'Role: Engineer. ' + '🙂'.repeat(9000);
  const result = await service.preview('owner', { text: long, consent: true, ai: { mode: 'byok', provider: 'openai', apiKey: 'fixture-provider-key', model: 'fixture' } });
  assert.equal(calls, 1); assert.equal(result.fields.jobDescription, long); assert.match(result.message, /beginning/);
});

test('AI requests are owner-scoped, rate bounded and never automatically retried', async () => {
  let calls = 0; let release: (value: unknown) => void = () => {};
  const service = createJobAiPreviewService(async () => { calls++; return new Promise(resolve => { release = resolve; }); });
  const first = service.preview('a', input);
  await assert.rejects(service.preview('a', input), error => error instanceof AiError && error.statusCode === 429);
  release(output); await first;
  assert.equal(calls, 1);
  const failing = createJobAiPreviewService(async () => { calls++; throw new AiError('Provider unavailable', 502); });
  const before = calls;
  for (let i = 0; i < 3; i++) await assert.rejects(failing.preview('a', input), /Provider unavailable/);
  await assert.rejects(failing.preview('a', input), /Too many AI/);
  assert.equal(calls - before, 3);
  await assert.rejects(failing.preview('b', input), /Provider unavailable/);
});
