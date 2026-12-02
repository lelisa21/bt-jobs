const test = require('node:test');
const assert = require('node:assert/strict');
const { isDirectApplicationUrl } = require('../src/jobs/application-link');

const listingUrl = 'https://www.ethiotechjobs.com/jobs/sample-role';

test('accepts job-specific application pages and external forms', () => {
  assert.equal(isDirectApplicationUrl(
    'https://geezjobs.com/job-application/sample-role',
    'https://geezjobs.com/job-detail/sample-role',
    'Apply for this Job'
  ), true);
  assert.equal(isDirectApplicationUrl(
    'https://www.ethiotechjobs.com/jobs/sample-role/apply',
    listingUrl,
    'Apply'
  ), true);
  assert.equal(isDirectApplicationUrl(
    'https://forms.gle/AbCd123',
    listingUrl,
    'Application form'
  ), true);
});

test('rejects career guides, account application dashboards, and generic apply routes', () => {
  assert.equal(isDirectApplicationUrl('https://geezjobs.com/career-guide', listingUrl, 'Apply Now'), false);
  assert.equal(isDirectApplicationUrl('https://www.ethiotechjobs.com/me/applications', listingUrl, 'Apply on EthioTechJobs'), false);
  assert.equal(isDirectApplicationUrl('https://www.ethiotechjobs.com/apply', listingUrl, 'Apply'), false);
  assert.equal(isDirectApplicationUrl(listingUrl, listingUrl, 'Apply'), false);
});
