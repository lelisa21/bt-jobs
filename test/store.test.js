const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bikattech-store-'));
const seenFile = path.join(dataDir, 'seen.json');
process.env.DATA_DIR = dataDir;
process.env.DRY_RUN = 'false';

function freshStore() {
  const modulePath = require.resolve('../src/storage/seen-store');
  delete require.cache[modulePath];
  return require(modulePath);
}

after(() => {
  delete require.cache[require.resolve('../src/storage/seen-store')];
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('creates and reloads the persistent seen store', () => {
  const store = freshStore();
  assert.equal(store.isEmpty(), true);

  store.mark('job:1', { status: 'posted' });

  assert.equal(freshStore().has('job:1'), true);
});

test('fails explicitly without overwriting corrupt store data', () => {
  fs.writeFileSync(seenFile, '{broken json');
  const store = freshStore();

  assert.throws(() => store.has('job:1'), /Invalid JSON in seen store/);
  assert.equal(fs.readFileSync(seenFile, 'utf8'), '{broken json');
});

test('rejects invalid seen-store structures and entries', () => {
  fs.writeFileSync(seenFile, JSON.stringify({ seen: [] }));
  assert.throws(() => freshStore().has('job:1'), /Invalid seen store format/);

  fs.writeFileSync(seenFile, JSON.stringify({ seen: { 'job:1': {} } }));
  assert.throws(() => freshStore().has('job:1'), /Invalid seen store entry/);
});
