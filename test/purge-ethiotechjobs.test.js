import assert from 'node:assert/strict';
import { test } from 'node:test';
import purgeEthiotechjobs from '../scripts/purge-ethiotechjobs.js';

const {
  isEthioTechSource,
  opportunitySeenKeys,
  parseArgs,
  remainingCatalogSources,
} = purgeEthiotechjobs;

test('EthioTechJobs purge requires both explicit apply and source confirmation', () => {
  assert.deepEqual(parseArgs([]), { apply: false });
  assert.throws(() => parseArgs(['--apply']), /requires both --apply/);
  assert.throws(() => parseArgs(['--confirm=ethiotechjobs']), /requires both --apply/);
  assert.deepEqual(parseArgs(['--apply', '--confirm=ethiotechjobs']), { apply: true });
  assert.throws(() => parseArgs(['--all']), /Usage:/);
});

test('catalog purge removes EthioTechJobs attribution but retains other-source records', () => {
  const sources = [
    { name: 'ethiotechjobs', url: 'https://ethiotechjobs.com/jobs/1' },
    { name: 'afriwork', url: 'https://afriworket.com/jobs/2' },
    { name: 'Unknown', url: 'https://www.ethiotechjobs.com/jobs/3' },
  ];

  assert.equal(isEthioTechSource(sources[0]), true);
  assert.equal(isEthioTechSource(sources[1]), false);
  assert.deepEqual(remainingCatalogSources(sources), [sources[1]]);
});

test('purge identifies source opportunity seen keys without deleting unrelated keys', () => {
  const keys = opportunitySeenKeys([{
    canonical_url: 'https://ethiotechjobs.com/jobs/1',
    category: 'job',
    dedupe_key: 'job-identity',
  }]);

  assert.match(keys[0], /^u:[a-f0-9]{16}$/);
  assert.deepEqual(keys.slice(1), ['c:job:job-identity', 'c:job-identity']);
});
