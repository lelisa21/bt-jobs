const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const dotenv = require('dotenv');
dotenv.config = () => ({});

const cfg = require('../src/config');
cfg.dryRun = true;
cfg.supabaseConfigured = false;
cfg.jobTimeZone = 'Africa/Addis_Ababa';

const sourceScraper = require('../src/sources/scraper');
const seenStore = require('../src/storage/seen-store');
const { canonicalizeUrl } = require('../src/jobs/dedupe');
const seenRows = new Map();
const itemDetails = new Map();
let detailFetches = 0;

seenStore.hasMany = async (keys) => new Set(keys.filter((key) => {
  const row = seenRows.get(key);
  return row && row.status !== 'candidate-discovered';
}));
seenStore.get = async (key) => {
  const row = seenRows.get(key);
  return row ? { status: row.status, metadata: row } : null;
};
seenStore.mark = async (key, metadata) => seenRows.set(key, metadata);
sourceScraper.listItems = async () => testItems;
sourceScraper.fetchDetail = async (_source, item) => {
  detailFetches++;
  return {
    title: item.title,
    url: item.url,
    text: '',
    publishedAt: itemDetails.get(item.url) || null,
  };
};
sourceScraper.sleep = async () => {};

const testItems = [
  { title: 'Yesterday listing', url: 'https://source.example/jobs/yesterday', publishedAt: 'yesterday' },
  { title: 'Undated listing', url: 'https://source.example/jobs/undated' },
  { title: 'Detail is old', url: 'https://source.example/jobs/detail-old', publishedAt: 'today' },
  { title: 'Current listing', url: 'https://source.example/jobs/current', publishedAt: 'today' },
];
itemDetails.set(testItems[2].url, 'yesterday');
itemDetails.set(testItems[3].url, 'today');

const { collectTodayCandidates } = require('../src/jobs/pipeline');

function keyFor(url) {
  const canonical = canonicalizeUrl(url) || url;
  const hash = crypto.createHash('sha1').update(canonical).digest('hex').slice(0, 16);
  return `u:${hash}`;
}

test('collection skips old and undated listings without re-fetching them on later runs', async () => {
  const stats = { errors: [] };
  const sources = [{ name: 'Test source', max_items_per_run: 10 }];
  const candidates = await collectTodayCandidates(sources, stats);

  assert.deepEqual(candidates.map(({ item }) => item.title), ['Current listing']);
  assert.equal(detailFetches, 3);
  assert.equal(seenRows.get(keyFor(testItems[0].url)).status, 'not-published-today');
  assert.equal(seenRows.get(keyFor(testItems[1].url)).status, 'missing-published-date');
  assert.equal(seenRows.get(keyFor(testItems[2].url)).status, 'not-published-today');
  assert.equal(stats.outsidePublicationWindow, 2);
  assert.equal(stats.missingPublishedDate, 1);
  assert.equal(candidates[0].published.day, require('../src/sources/publication-date').localDateKey(new Date(), cfg.jobTimeZone));

  seenRows.get(keyFor(testItems[3].url)).status = 'catalogued';
  const nextRunCandidates = await collectTodayCandidates(sources, stats);

  assert.deepEqual(nextRunCandidates, []);
  assert.equal(detailFetches, 3);
});
