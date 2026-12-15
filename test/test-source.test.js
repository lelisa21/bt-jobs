import test from 'node:test';
import assert from 'node:assert/strict';
import testSourceModule from '../src/sources/test-source.js';
const { testSource } = testSourceModule;

test('reports source resolution and application candidates without exposing contact data or URL queries', async () => {
  const listingUrl = 'https://board.example/job/70adf632-6553-419c-9e53-e009cd090908?campaign=private';
  const finalUrl = 'https://company.example/careers/software-engineer?session=private#apply';
  let traceWasRequested = false;
  const result = await testSource({
    name: 'board',
    url: 'https://board.example/jobs',
    respect_robots: true,
  }, 5, {
    listItems: async (source) => {
      assert.equal(source.respect_robots, true);
      return [{ url: listingUrl, title: 'Software Developer' }];
    },
    fetchDetail: async (_source, _item, options) => {
      traceWasRequested = options.traceOriginalSource;
      return {
        source: 'company.example',
        url: finalUrl,
        title: 'Software Developer',
        titleObserved: true,
        text: 'Design, build, and maintain production software applications for a growing engineering team.',
        candidates: [
          '"Apply Now" -> https://company.example/apply/software-engineer?token=private',
          '"Documents for dev [at] company [dot] org" -> https://company.example/attachments/contact%40company.example?token=private',
          '"Callback number" -> https://company.example/attachments/+251911222333?token=private',
          'email -> contact@example.com',
          'phone -> +251 911 222 333',
        ],
        sourceResolution: {
          status: 'resolved',
          steps: [{
            fromUrl: listingUrl,
            candidateUrl: finalUrl,
            label: 'View original posting',
            outcome: 'followed',
          }],
        },
      };
    },
  });

  const [preview] = result.previews;
  assert.equal(traceWasRequested, true);
  assert.equal(preview.listedUrl, 'https://board.example/job/70adf632-6553-419c-9e53-e009cd090908');
  assert.equal(preview.url, 'https://company.example/careers/software-engineer');
  assert.equal(preview.source, 'company.example');
  assert.equal(preview.titleObserved, true);
  assert.equal(preview.sourceResolution.status, 'resolved');
  assert.equal(preview.sourceResolution.steps[0].candidateUrl, 'https://company.example/careers/software-engineer');
  assert.deepEqual(preview.candidates[0], {
    label: 'Apply Now',
    host: 'company.example',
    path: '/apply/software-engineer',
    url: 'https://company.example/apply/software-engineer',
  });
  assert.equal(preview.candidates.length, 3);
  assert.match(preview.candidates[1].url, /^https:\/\/company\.example\/attachments\//);
  assert.match(preview.candidates[2].url, /^https:\/\/company\.example\/attachments\//);
  assert.doesNotMatch(JSON.stringify(preview), /contact%40company\.example|dev \[at\] company \[dot\] org/i);
  assert.doesNotMatch(JSON.stringify(preview), /251911222333/);
  assert.deepEqual(preview.preview.apply, {
    method: 'link',
    url: 'https://company.example/apply/software-engineer',
    hasEmail: true,
    hasPhone: true,
    emailSubjectPresent: false,
    resolvedFrom: 'Apply Now',
  });
  assert.equal(preview.rejectionCode, null);
  assert.equal(JSON.stringify(preview).includes('private'), false);
  assert.equal(JSON.stringify(preview).includes('contact@example.com'), false);
  assert.equal(JSON.stringify(preview).includes('+251 911 222 333'), false);
});

test('reports precise reasons for source-preview extraction rejections', async () => {
  const listings = [
    { url: 'https://board.example/missing-title', title: '' },
    { url: 'https://board.example/short-description', title: 'Software Engineer' },
    { url: 'https://board.example/non-tech', title: 'Finance Manager' },
    { url: 'https://board.example/unrecognized', title: 'Business Analyst' },
    { url: 'https://board.example/closed', title: 'Software Developer' },
  ];
  const details = new Map([
    [listings[0].url, { title: '', text: 'A sufficiently long description for this listing to pass the text-length check.' }],
    [listings[1].url, { title: listings[1].title, text: 'Too short.' }],
    [listings[2].url, { title: listings[2].title, text: 'A sufficiently long description for a finance and accounting role that is not technology work.' }],
    [listings[3].url, { title: listings[3].title, text: 'A sufficiently long description for a business role that does not match the technology title allowlist.' }],
    [listings[4].url, { title: listings[4].title, text: `A software engineering role with enough description to assess the listing. ${'Details. '.repeat(12)} Applications are closed.` }],
  ]);
  const result = await testSource({
    name: 'board',
    url: 'https://board.example/jobs',
  }, 10, {
    listItems: async () => listings,
    fetchDetail: async (_source, item) => ({
      source: 'board',
      url: item.url,
      candidates: [],
      ...details.get(item.url),
    }),
  });

  assert.deepEqual(result.previews.map(({ rejectionCode }) => rejectionCode), [
    'MISSING_TITLE',
    'DESCRIPTION_TOO_SHORT',
    'EXCLUDED_NON_TECH_ROLE',
    'TECH_ROLE_NOT_RECOGNIZED',
    'APPLICATIONS_CLOSED',
  ]);
  assert.ok(result.previews.every(({ rejectionReason, preview }) => rejectionReason && preview === null));
});
