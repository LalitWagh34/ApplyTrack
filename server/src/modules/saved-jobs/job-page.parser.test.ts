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
