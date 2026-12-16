import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJobPage } from './job-page.parser.js';

const url = 'https://careers.example/jobs/123';
const json = (value: unknown) => `<script type="application/ld+json">${JSON.stringify(value).replace(/</g, '\\u003c')}</script>`;
test('job previews read graph references, location, salary and deadline as plain text', () => {
  const preview = parseJobPage(json({ '@graph': [
    { '@id': '#company', '@type': 'Organization', name: 'Example &amp; Company' },
    { '@type': ['Thing', 'JobPosting'], title: 'Engineer', hiringOrganization: { '@id': '#company' },
      description: '<p>Build &lt;tools&gt;.</p><script>doBadThings()</script><ul><li>Accessible apps</li></ul>',
      jobLocation: [{ address: { addressLocality: 'Pune', addressRegion: 'MH', addressCountry: 'IN' } }], jobLocationType: 'TELECOMMUTE',
      baseSalary: { currency: 'INR', value: { minValue: 1200000, maxValue: 1800000, unitText: 'YEAR' } }, validThrough: '2026-12-31T23:59:00+05:30' }
  ] }), url);
  assert.equal(preview.status, 'extracted'); assert.equal(preview.fields.jobUrl, url);
  assert.equal(preview.fields.companyName, 'Example & Company'); assert.equal(preview.fields.roleTitle, 'Engineer');
  assert.equal(preview.fields.location, 'Remote / Pune, MH, IN'); assert.equal(preview.fields.salaryRange, 'INR 1200000–1800000 YEAR');
  assert.equal(preview.fields.deadline, '2026-12-31'); assert.match(preview.fields.jobDescription || '', /Build <tools>/); assert.doesNotMatch(preview.fields.jobDescription || '', /doBadThings/);
});
test('job previews keep the original link for malformed, blocked, multiple-job and title-only pages', () => {
  const malformed = parseJobPage('<script type="application/ld+json">broken</script><meta content="Developer &amp; Researcher" property="og:title">', url);
  assert.equal(malformed.status, 'partial'); assert.equal(malformed.fields.roleTitle, 'Developer & Researcher');
  assert.equal(parseJobPage('<title>Sign in | Company</title>', url).fields.roleTitle, undefined);
  const several = parseJobPage(json([{ '@type': 'JobPosting', title: 'One' }, { '@type': 'JobPosting', title: 'Two' }]), url);
  assert.deepEqual(several.fields, { jobUrl: url }); assert.match(several.message, /several jobs/);
  const hidden = parseJobPage('<!--' + json({ '@type': 'JobPosting', title: 'Fake' }) + '--><title>Real page</title>', url);
  assert.equal(hidden.source, 'page-title'); assert.equal(hidden.fields.roleTitle, 'Real page');
});
test('job previews limit imported fields and ignore invalid dates or unknown fields', () => {
  const preview = parseJobPage(json({ '@type': 'JobPosting', title: 'Role'.repeat(200), hiringOrganization: { name: 'C'.repeat(500) },
    description: 'x'.repeat(22000), validThrough: '2026-02-30', notes: 'Do not import', userId: 'other' }), url);
  assert.equal(preview.fields.roleTitle?.length, 300); assert.equal(preview.fields.companyName?.length, 200); assert.equal(preview.fields.jobDescription?.length, 20000);
  assert.equal(preview.fields.deadline, undefined); assert.equal('notes' in preview.fields, false); assert.equal('userId' in preview.fields, false);
});

test('ordinary job HTML supplies explicit fields while excluding navigation and hidden content', () => {
  const preview = parseJobPage(`<html><head><title>Careers at Acme</title></head><body>
    <nav><h1>Other role</h1><p>Company: Wrong</p></nav>
    <main><h1>Software Engineer</h1><p>Company: Acme</p><p>Location: Pune, India</p>
      <p>Salary: INR 1000000–1500000 per year</p><p>Apply by: 2099-12-31</p>
      <div hidden><p>Company: Hidden</p></div><div aria-hidden="true">Location: Hidden</div>
      <div style="display: none">Salary: INR 1</div>
      <section class="job-description"><h2>About the role</h2><p>Build reliable services and collaborate with our engineering team.</p>
        <div class="cookie-banner">Accept all cookies and subscribe.</div><script>privateScript()</script></section>
    </main><footer>Company: Footer company</footer></body></html>`, url);
  assert.equal(preview.status, 'extracted'); assert.equal(preview.source, 'page-content');
  assert.equal(preview.fields.roleTitle, 'Software Engineer'); assert.equal(preview.fields.companyName, 'Acme');
  assert.equal(preview.fields.location, 'Pune, India'); assert.equal(preview.fields.deadline, '2099-12-31');
  assert.equal(preview.fields.salaryRange, 'INR 1000000–1500000 per year');
  assert.match(preview.fields.jobDescription || '', /Build reliable services/);
  assert.doesNotMatch(preview.fields.jobDescription || '', /cookies|privateScript|Footer|Hidden/);
});

test('readable headings and job metadata work without a platform-specific adapter', () => {
  const preview = parseJobPage(`<meta property="og:title" content="Product Designer at Example Studio">
    <meta name="description" content="Join our team in this design role to build accessible products for customers.">
    <meta property="job:location" content="Remote"><meta property="job:salary" content="Competitive">`, url);
  assert.equal(preview.fields.roleTitle, 'Product Designer'); assert.equal(preview.fields.companyName, 'Example Studio');
  assert.equal(preview.fields.location, 'Remote'); assert.equal(preview.fields.salaryRange, undefined);
  assert.match(preview.fields.jobDescription || '', /accessible products/);
  const section = parseJobPage('<main><h1>Research Associate</h1><p>Employer: Example Lab</p><h2>Responsibilities</h2><p>Conduct experiments, document findings and share research with the team.</p></main>', url);
  assert.match(section.fields.jobDescription || '', /Conduct experiments/);
});

test('generic pages, closed postings and multiple visible jobs never become a guessed role', () => {
  for (const title of ['Careers', 'Careers at Acme', 'Careers | Acme', 'Home | Example', 'Join our team', 'Search jobs', 'Sign in', 'Just a moment']) {
    const preview = parseJobPage(`<title>${title}</title><main><h1>${title}</h1><p>Welcome to our website.</p></main>`, url);
    assert.equal(preview.fields.roleTitle, undefined, title);
    assert.equal(preview.status, 'unavailable');
  }
  const closed = parseJobPage('<main><h1>Software Engineer</h1><p>This job is no longer available.</p></main>', url);
  assert.equal(closed.status, 'unavailable'); assert.deepEqual(closed.fields, { jobUrl: url }); assert.match(closed.message, /closed/);
  const stale = parseJobPage(json({ '@type': 'JobPosting', title: 'Engineer', hiringOrganization: { name: 'Acme' }, description: 'Old job description' }) + '<main><p>This position has been filled.</p></main>', url);
  assert.equal(stale.status, 'unavailable'); assert.deepEqual(stale.fields, { jobUrl: url });
  const multiple = parseJobPage('<main><h1>Software Engineer</h1><h1>Product Designer</h1><p>Company: Example</p></main>', url);
  assert.deepEqual(multiple.fields, { jobUrl: url }); assert.match(multiple.message, /several jobs/);
});

test('sparse structured data is partial and matching HTML can fill its missing fields', () => {
  const structured = json({ '@type': 'JobPosting', title: 'Engineer', hiringOrganization: { name: 'Acme' } });
  const sparse = parseJobPage(structured, url);
  assert.equal(sparse.status, 'partial'); assert.match(sparse.message, /2\/6 fields/);
  const combined = parseJobPage(structured + '<main><h1>Engineer</h1><p>Company: Acme</p><p>Location: Remote</p><div id="job-description">Build reliable products and maintain services used by our customers every day.</div></main>', url);
  assert.equal(combined.source, 'structured-data'); assert.equal(combined.status, 'extracted');
  assert.equal(combined.fields.location, 'Remote'); assert.match(combined.fields.jobDescription || '', /Build reliable products/);
  const conflicting = parseJobPage(structured + '<main><h1>Designer</h1><p>Location: London</p></main>', url);
  assert.equal(conflicting.fields.location, undefined);
  assert.equal(parseJobPage(json({ '@type': 'JobPosting', validThrough: '2099-12-31garbage' }), url).fields.deadline, undefined);
});

test('neighboring labels, ambiguous values and JavaScript shells leave uncertain fields blank', () => {
  const preview = parseJobPage('<main><h1>Engineer</h1><div>Company</div><div>Location: Remote</div><p>Employer: Acme</p><p>Employer: Other</p><p>Salary: Competitive</p><p>Apply by: 12/10/2027</p></main>', url);
  assert.equal(preview.fields.companyName, undefined); assert.equal(preview.fields.location, 'Remote');
  assert.equal(preview.fields.salaryRange, undefined); assert.equal(preview.fields.deadline, undefined);
  assert.equal(preview.status, 'partial');
  const shell = parseJobPage('<title>Careers</title><div id="root"></div><script>window.job={title:"Secret Engineer",company:"Secret"}</script>', url);
  assert.deepEqual(shell.fields, { jobUrl: url }); assert.equal(shell.status, 'unavailable');
});
