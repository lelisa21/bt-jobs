import test from 'node:test';
import assert from 'node:assert/strict';
import claimPublishModule from '../src/jobs/claim-publish.js';
const { claimAndPublish } = claimPublishModule;

test('atomic publish claim lets only one concurrent runner send a deduped opportunity', async () => {
  const claimedKeys = new Set();
  let sends = 0;
  const claim = async () => {
    const key = 'same-dedupe-key';
    if (claimedKeys.has(key)) return { claimed: false };
    claimedKeys.add(key);
    return { claimed: true, opportunityId: 'op-1' };
  };
  const run = () => claimAndPublish({
    claim,
    publish: async () => ({ messageId: ++sends }),
  });

  const results = await Promise.all([run(), run()]);

  assert.equal(sends, 1);
  assert.equal(results.filter((result) => result.claimed).length, 1);
  assert.equal(results.filter((result) => result.duplicate).length, 1);
});
