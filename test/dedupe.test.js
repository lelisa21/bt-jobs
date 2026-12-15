import test from 'node:test';
import assert from 'node:assert/strict';
import dedupeModule from '../src/jobs/dedupe.js';
const { canonicalizeUrl, createJobDedupeKey, isFresh, isSimilarJob } = dedupeModule;

test('canonical URL removes tracking, fragments, www, and trailing slash', () => {
  assert.equal(
    canonicalizeUrl('https://www.example.com/jobs/123/?utm_source=mail&ref=weekly&lang=en#apply'),
    'https://example.com/jobs/123?lang=en'
  );
});

test('job dedupe includes company and location when available', () => {
  const shared = { title: 'IT Project Manager', publishedAt: '2026-12-02T09:00:00.000Z' };
  const first = createJobDedupeKey({ ...shared, company: 'One Ltd', location: 'Addis Ababa' });
  const second = createJobDedupeKey({ ...shared, company: 'Two Ltd', location: 'Addis Ababa' });
  const third = createJobDedupeKey({ ...shared, company: 'One Ltd', location: 'Dire Dawa' });
  assert.notEqual(first, second);
  assert.notEqual(first, third);
  assert.equal(first, createJobDedupeKey({ ...shared, company: ' ONE LTD ', location: 'Addis Ababa' }));
});

test('freshness uses publication date and accepts undated items at first sight', () => {
  const now = new Date('2026-12-02T12:00:00.000Z');
  assert.equal(isFresh('2026-12-01T12:00:00.000Z', 72, now), true);
  assert.equal(isFresh('2026-11-28T12:00:00.000Z', 72, now), false);
  assert.equal(isFresh(null, 72, now, now.toISOString()), true);
});

test('similarity dedupe uses title and description while preserving different named employers', () => {
  const first = {
    title: 'Senior Software Engineer',
    company: 'Alpha Systems',
    location: 'Addis Ababa',
    overview: 'Design and build secure cloud services for customer teams.',
    requirements: ['Five years of production engineering experience.'],
  };
  const existing = {
    title: first.title,
    source_url: 'https://alpha.example/jobs/one',
    data: first,
    apply: {},
  };
  assert.equal(isSimilarJob(first, existing), true);
  assert.equal(isSimilarJob({ ...first, company: 'Beta Systems' }, existing), false);
});
