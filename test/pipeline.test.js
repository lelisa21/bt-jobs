const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { seed } = require('../src/jobs/pipeline');

test('does not mark any listings seen if a source fails during first-run seeding', async () => {
  let marked;
  const result = await seed(
    [{ name: 'good' }, { name: 'broken' }],
    async (source) => {
      if (source.name === 'broken') throw new Error('temporarily unavailable');
      return [{ url: 'https://ethiotechjobs.com/jobs/dd11d5ef-d77d-47a6-a151-ed7232fc56f2' }];
    },
    (...args) => { marked = args; }
  );

  assert.equal(result.count, 0);
  assert.deepEqual(result.errors, ['broken: seed failed: temporarily unavailable']);
  assert.equal(marked, undefined);
});

test('marks all source listings seen when first-run seeding succeeds', async () => {
  let marked;
  const items = [
    { url: 'https://ethiotechjobs.com/jobs/dd11d5ef-d77d-47a6-a151-ed7232fc56f2' },
    { url: 'https://www.ethiojobs.net/job/0L23GizjSd-senior-network-and-system-administrator' },
  ];
  const result = await seed(
    [{ name: 'source' }],
    async () => items,
    (...args) => { marked = args; }
  );
  const keys = items.map((item) =>
    'u:' + crypto.createHash('sha1').update(item.url).digest('hex').slice(0, 16)
  );

  assert.equal(result.count, items.length);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(marked, [keys, { status: 'seeded' }]);
});

test('does not initialize deduplication state when a source returns no listings', async () => {
  let marked = false;
  const result = await seed(
    [{ name: 'ethiotechjobs' }],
    async () => [],
    () => { marked = true; }
  );

  assert.equal(result.count, 0);
  assert.deepEqual(result.errors, [
    'ethiotechjobs: seed returned 0 listings; refusing to initialize deduplication state',
  ]);
  assert.equal(marked, false);
});
