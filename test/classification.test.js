const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyOpportunity } = require('../src/classify/classifier');
const { getExtractor } = require('../src/extractors');

test('classifier finds job and non-job technology opportunities with reasons', () => {
  const job = classifyOpportunity('Senior Software Engineer', 'Build backend services');
  assert.equal(job.category, 'job');
  assert.ok(job.relevance_score >= 8);
  assert.ok(job.reasons.some((reason) => reason === 'positive:software'));
  assert.equal(classifyOpportunity('IT Project Manager', 'Coordinate technology projects').category, 'job');
  assert.equal(classifyOpportunity('Data Engineer (Azure / Fabric)', 'Build data pipelines and cloud data systems').category, 'job');

  const scholarship = classifyOpportunity('Technology scholarship', 'Funding for computer science students');
  assert.equal(scholarship.category, 'scholarship');
  assert.equal(classifyOpportunity('Scholarship for accountants', 'Accounting program').accepted, false);
});

test('keyword weights and thresholds are editable through settings', () => {
  const strong = classifyOpportunity('Backend developer', 'Python services', {
    classification_keywords: { positive: [{ term: 'backend', weight: 4 }], threshold: 10 },
  });
  const rejected = classifyOpportunity('Backend developer', 'Python services', {
    classification_keywords: { positive: [{ term: 'backend', weight: 0.1 }], threshold: 90 },
  });
  assert.equal(strong.accepted, true);
  assert.equal(rejected.accepted, false);
});

test('extractor plugins enforce category-specific required fields', () => {
  const scholarship = getExtractor('scholarship');
  assert.deepEqual(scholarship.validate({ title: 'STEM Award', overview: 'Funding', organisation: 'Foundation', deadline: '2027-01-01' }), { ok: true, errors: [] });
  assert.ok(getExtractor('event').validate({ title: 'Tech Meetup', overview: 'Talks' }).errors.includes('MISSING_EVENT_DATE_OR_VENUE'));
});

test('general extractor separates learning outcomes from requirements', () => {
  const { extractGeneral } = require('../src/extractors');
  const data = extractGeneral({
    title: 'Developer Bootcamp',
    text: 'Overview: Learn web development\nWhat you’ll learn: React\nRequirements: Basic HTML\nEligibility: Early-career developers',
    candidates: [],
  }, 'internship');
  assert.equal(data.what_youll_learn, 'React');
  assert.equal(data.requirements, 'Basic HTML');
});
