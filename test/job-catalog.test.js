const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bikattech-catalog-'));
const catalogFile = path.join(tempDir, 'jobs.json');
process.env.JOB_CATALOG_FILE = catalogFile;

const { createJobRecord } = require('../src/jobs/job-record');
const catalogPath = require.resolve('../src/storage/job-catalog-store');

function freshCatalog() {
  delete require.cache[catalogPath];
  return require(catalogPath);
}

function makeJob(source, url) {
  return createJobRecord({
    title: 'Senior Network and System Administrator',
    company: 'Global Insurance Company',
    job_type: 'Full time',
    overview: 'Maintain network, Microsoft, Linux, and MariaDB systems for a global insurance company.',
    responsibilities: ['Support and administer network and systems infrastructure'],
    requirements: ['Computer Science or Information Technology', '4+ years in Insurance'],
    apply: { method: 'platform_only', emails: [], phones: [] },
    hashtags: [],
  }, { source, url }, '2026-11-27T00:00:00.000Z');
}

after(() => {
  delete require.cache[catalogPath];
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('upserts a canonical job and combines source links', () => {
  const store = freshCatalog();
  const geezJobs = makeJob('ethiotechjobs', 'https://ethiotechjobs.com/jobs/dd11d5ef-d77d-47a6-a151-ed7232fc56f2');
  const ethioJobs = makeJob('ethiojobs', 'https://www.ethiojobs.net/job/0L23GizjSd-senior-network-and-system-administrator');

  assert.equal(geezJobs.id, ethioJobs.id);
  assert.equal(store.upsert(geezJobs).created, true);
  assert.equal(store.upsert(ethioJobs).created, false);

  const saved = store.findById(geezJobs.id);
  assert.deepEqual(saved.sources.map((source) => source.name).sort(), ['ethiojobs', 'ethiotechjobs']);
  assert.equal(store.list().length, 1);
});

test('uses the same identity for source copies with no company name', () => {
  const first = createJobRecord({
    title: 'Network Administrator',
    apply: {},
  }, { source: 'geezjobs', url: 'https://geezjobs.com/job-detail/network-admin' });
  const second = createJobRecord({
    title: 'Network Administrator',
    apply: {},
  }, { source: 'ethiojobs', url: 'https://ethiojobs.net/job/network-admin' });

  assert.equal(first.id, second.id);
});

test('refreshes last-seen time when a source still lists a saved job', () => {
  const store = freshCatalog();
  const record = makeJob('ethiotechjobs', 'https://ethiotechjobs.com/jobs/dd11d5ef-d77d-47a6-a151-ed7232fc56f2');
  store.upsert(record);

  assert.equal(store.touchSourceListings('ethiotechjobs', [{ url: record.sources[0].url }]), true);
  assert.equal(store.touchSourceListings('missing-source', [{ url: record.sources[0].url }]), false);
});

test('refuses to replace a damaged public catalog', () => {
  fs.writeFileSync(catalogFile, '{broken json');
  const store = freshCatalog();

  assert.throws(() => store.list(), /Invalid JSON in job catalog/);
  assert.equal(fs.readFileSync(catalogFile, 'utf8'), '{broken json');
});
