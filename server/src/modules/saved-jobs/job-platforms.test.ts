import assert from 'node:assert/strict';
import test from 'node:test';
import { jobPlatformRequest, parsePlatformJob, mergePlatformPreview } from './job-platforms.js';
import { createJobPreviewService } from './job-preview.service.js';
import { parseJobPage } from './job-page.parser.js';
import { JobPageError } from './job-page.transport.js';

const greenhouse = 'https://job-boards.greenhouse.io/example/jobs/123?utm_source=share';
const id = '5ac21346-8e0c-4494-8e7a-3eb92ff77902';
const lever = `https://jobs.lever.co/example/${id}`;
const workday = 'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Technical-Program-Management-Intern---Summer-2027_JR2026667';
const ghData = { id: 123, title: 'Software Engineer', company_name: 'Example Inc', location: { name: 'Remote' }, content: '&lt;p&gt;Build reliable software and work with a small engineering team.&lt;/p&gt;' };

test('individual posting URLs map to bounded provider endpoints and preserve their identity', () => {
  assert.deepEqual(jobPlatformRequest(greenhouse), { provider: 'greenhouse', jobId: '123', endpoint: 'https://boards-api.greenhouse.io/v1/boards/example/jobs/123?pay_transparency=true' });
  assert.equal(jobPlatformRequest('https://boards.greenhouse.io/embed/job_app?for=example&token=123')?.endpoint, jobPlatformRequest(greenhouse)?.endpoint);
  assert.equal(jobPlatformRequest(lever + '/apply?source=test')?.endpoint, `https://api.lever.co/v0/postings/example/${id}`);
  assert.equal(jobPlatformRequest(lever.replace('jobs.lever.co', 'jobs.eu.lever.co'))?.endpoint, `https://api.eu.lever.co/v0/postings/example/${id}`);
  assert.equal(jobPlatformRequest(workday)?.endpoint, 'https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Technical-Program-Management-Intern---Summer-2027_JR2026667');
  assert.equal(jobPlatformRequest(workday.replace('/en-US/', '/'))?.jobId, 'JR2026667');
});

test('lookalike hosts, board indexes, credentials and path/query injection never create API requests', () => {
  for (const value of [
    'https://job-boards.greenhouse.io.evil.com/example/jobs/123', 'https://evil.greenhouse.io/example/jobs/123',
    'https://job-boards.greenhouse.io/example', 'https://boards.greenhouse.io/embed/job_app?for=../other&token=123',
    'https://boards.greenhouse.io/example/jobs/123/other', 'https://boards.greenhouse.io/example/jobs/123%2fother',
    'https://user:password@jobs.lever.co/example/' + id, 'https://jobs.lever.co.evil.com/example/' + id,
    'https://jobs.lever.co/example', 'https://jobs.lever.co/example/not-a-posting-id',
    workday.replace('myworkdayjobs.com', 'myworkdayjobs.com.evil.com'), workday.replace('/job/', '/job/%2f/'),
    'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite', 'https://company.example/jobs/123?gh_jid=123'
  ]) assert.equal(jobPlatformRequest(value), null, value);
});

test('Greenhouse fields come from the matching public posting, including explicit deadline and pay ranges', () => {
  const request = jobPlatformRequest(greenhouse)!;
  const result = parsePlatformJob(request, { ...ghData, application_deadline: '2099-12-31T23:59:00Z',
    pay_input_ranges: [{ title: 'US range', min_cents: 10000000, max_cents: 15000000, currency_type: 'USD' }] }, greenhouse)!;
  assert.equal(result.status, 'extracted'); assert.equal(result.source, 'platform-data');
  assert.equal(result.fields.companyName, 'Example Inc'); assert.equal(result.fields.roleTitle, 'Software Engineer');
  assert.equal(result.fields.deadline, '2099-12-31'); assert.equal(result.fields.salaryRange, 'US range: USD 100000–150000');
  assert.equal(result.fields.jobDescription, 'Build reliable software and work with a small engineering team.');
  assert.equal(result.fields.jobUrl, greenhouse); assert.equal('notes' in result.fields, false);
  assert.equal(parsePlatformJob(request, { ...ghData, id: 456 }, greenhouse), null);
  assert.equal(parsePlatformJob(request, [{ ...ghData }], greenhouse), null);
});

test('Lever retains description sections and location without inventing employer or deadline', () => {
  const result = parsePlatformJob(jobPlatformRequest(lever)!, { id, text: 'Software Engineer',
    categories: { location: 'Berlin', allLocations: ['Berlin', 'Paris'] }, workplaceType: 'remote',
    description: '<p>Build reliable services for customers.</p>', lists: [{ text: 'Requirements', content: '<li>TypeScript</li><li>Testing</li>' }],
    additionalPlain: 'We welcome applicants from different backgrounds.',
    salaryRange: { min: 80000, max: 100000, currency: 'EUR', interval: 'per-year-salary' }, createdAt: 1790000000000
  }, lever)!;
  assert.equal(result.status, 'partial'); assert.equal(result.fields.companyName, undefined); assert.equal(result.fields.deadline, undefined);
  assert.equal(result.fields.location, 'Remote / Berlin / Paris');
  assert.equal(result.fields.salaryRange, 'EUR 80000–100000 per-year-salary');
  assert.match(result.fields.jobDescription || '', /Requirements\nTypeScript\nTesting/);
  assert.match(result.fields.jobDescription || '', /welcome applicants/);
  assert.equal(parsePlatformJob(jobPlatformRequest(lever)!, { id: 'wrong', text: 'Engineer' }, lever), null);
});

test('HTML fills matching API gaps but never changes API values or merges a different role', () => {
  const platform = parsePlatformJob(jobPlatformRequest(lever)!, { id, text: 'Software Engineer', description: '<p>Original API description.</p>' }, lever)!;
  const html = parseJobPage('<main><h1>Software Engineer</h1><p>Company: Example Inc</p><p>Location: London</p></main>', lever);
  const merged = mergePlatformPreview(platform, html);
  assert.equal(merged.fields.companyName, 'Example Inc'); assert.equal(merged.fields.jobDescription, 'Original API description.');
  assert.equal(merged.fields.jobUrl, lever); assert.equal(merged.source, 'platform-data');
  const different = parseJobPage('<main><h1>Product Designer</h1><p>Company: Wrong company</p></main>', lever);
  assert.equal(mergePlatformPreview(platform, different).fields.companyName, undefined);
  const closed = parseJobPage('<main><p>This job is no longer available.</p></main>', lever);
  assert.equal(mergePlatformPreview(platform, closed).status, 'unavailable');
});

test('preview prefers complete platform data and bounds its request without fetching HTML', async () => {
  let htmlCalls = 0; let apiCalls = 0;
  const service = createJobPreviewService(async () => { htmlCalls++; return ''; }, async (url, expiresAt) => {
    apiCalls++; assert.equal(url, jobPlatformRequest(greenhouse)?.endpoint);
    assert.ok(expiresAt && expiresAt <= Date.now() + 5000 && expiresAt > Date.now()); return ghData;
  });
  assert.equal((await service.preview('owner', greenhouse)).fields.companyName, 'Example Inc');
  assert.equal(htmlCalls, 0); assert.equal(apiCalls, 1);
});

test('API failures and mismatched IDs fall back to HTML and preserve the user link', async () => {
  for (const payload of [null, { ...ghData, id: 999 }, new JobPageError('private diagnostic', 'blocked')]) {
    let htmlCalls = 0;
    const service = createJobPreviewService(async (url, expiresAt) => {
      htmlCalls++; assert.equal(url, greenhouse); assert.ok(expiresAt && expiresAt <= Date.now() + 12000);
      return '<main><h1>Software Engineer</h1><p>Company: Example Inc</p></main>';
    }, async () => { if (payload instanceof Error) throw payload; return payload; });
    const result = await service.preview('owner', greenhouse);
    assert.equal(htmlCalls, 1); assert.equal(result.fields.jobUrl, greenhouse); assert.equal(result.fields.companyName, 'Example Inc');
    assert.doesNotMatch(result.message, /private diagnostic/);
  }
});

test('partial platform data survives an inaccessible HTML page and unknown sites never call an API', async () => {
  const service = createJobPreviewService(async () => { throw new JobPageError('blocked', 'blocked'); }, async () => ({ id, text: 'Software Engineer', description: '<p>Build software.</p>' }));
  const result = await service.preview('owner', lever);
  assert.equal(result.source, 'platform-data'); assert.equal(result.status, 'partial'); assert.equal(result.fields.companyName, undefined);
  let apiCalls = 0;
  const generic = createJobPreviewService(async () => '<h1>Software Engineer</h1>', async () => { apiCalls++; return {}; });
  assert.equal((await generic.preview('owner', 'https://company.example/jobs/123')).fields.roleTitle, 'Software Engineer');
  assert.equal(apiCalls, 0);
});

test('Workday retains HTML fallback while its public-data format verification is pending', async () => {
  let apiCalls = 0;
  const service = createJobPreviewService(async () => '<main><h1>Technical Program Management Intern</h1></main>', async () => { apiCalls++; return {}; });
  const result = await service.preview('owner', workday);
  assert.equal(apiCalls, 0); assert.equal(result.fields.roleTitle, 'Technical Program Management Intern');
  assert.equal(result.fields.jobUrl, workday);
});
