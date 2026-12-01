import assert from 'node:assert/strict';
import test from 'node:test';
import { matchOpportunityApplications, jobPostingUrl } from './application-identity.js';

const candidate = { id: 'saved', companyName: 'callMissed', roleTitle: 'Software Engineer', appliedDate: new Date('2026-11-28'), jobUrl: 'https://x.com/jobs/status/123' };
test('a Twitter-saved application matches a nearby Gmail confirmation without requiring a social URL', () => {
  assert.deepEqual(matchOpportunityApplications([candidate], { companyName: 'callMissed Pvt Ltd', roleTitle: 'SDE', appliedDate: new Date('2026-11-29') }), [{ id: 'saved', confidence: 'exact', reason: 'company-role' }]);
});
test('unknown roles and missing dates require review rather than automatic linking', () => {
  assert.equal(matchOpportunityApplications([candidate], { companyName: 'callMissed', roleTitle: 'Role not specified', appliedDate: new Date('2026-11-29') })[0]?.confidence, 'possible');
  assert.equal(matchOpportunityApplications([candidate], { companyName: 'callMissed', roleTitle: 'Software Engineer' })[0]?.confidence, 'possible');
});
test('different known roles and repeat applications outside seven days remain separate', () => {
  assert.deepEqual(matchOpportunityApplications([candidate], { companyName: 'callMissed', roleTitle: 'Product Designer', appliedDate: new Date('2026-11-29') }), []);
  assert.deepEqual(matchOpportunityApplications([candidate], { companyName: 'callMissed', roleTitle: 'Software Engineer', appliedDate: new Date('2026-10-29') }), []);
  assert.deepEqual(matchOpportunityApplications([candidate], { companyName: 'Other Company', roleTitle: 'Software Engineer', appliedDate: new Date('2026-11-29') }), []);
});
test('tracking parameters do not split a posting, while conflicting requisitions remain separate', () => {
  const app = { ...candidate, jobUrl: 'https://example.test/jobs/123?utm_source=mail' };
  assert.equal(matchOpportunityApplications([app], { ...candidate, jobUrl: 'https://example.test/jobs/123' })[0]?.confidence, 'exact');
  assert.deepEqual(matchOpportunityApplications([app], { ...candidate, jobUrl: 'https://example.test/jobs/456' }), []);
});
test('only job links available in the preview are extracted, without fetching them', () => {
  assert.equal(jobPostingUrl('See https://example.test/jobs/123?utm_source=mail.'), 'https://example.test/jobs/123');
  assert.equal(jobPostingUrl('https://x.com/person/status/123 https://example.test/privacy'), null);
});
