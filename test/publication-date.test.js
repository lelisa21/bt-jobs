const test = require('node:test');
const assert = require('node:assert/strict');
const { extractPublicationValue } = require('../src/sources/publication-date');

test('publication date extraction requires an explicit posted or published label', () => {
  assert.equal(extractPublicationValue('Posted 5 hours ago\nFull Stack Developer'), '5 hours ago');
  assert.equal(extractPublicationValue('Date Published:\n2026-12-05\nJob details'), '2026-12-05');
  assert.equal(extractPublicationValue('Our team is hiring today. Apply now.'), null);
});
