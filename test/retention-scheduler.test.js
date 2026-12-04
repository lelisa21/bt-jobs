const test = require('node:test');
const assert = require('node:assert/strict');
const opportunityStore = require('../src/storage/opportunity-store');
const seenStore = require('../src/storage/seen-store');
const settingsStore = require('../src/storage/settings-store');
const scheduler = require('../src/core/scheduler');

test('scheduler prunes retained job data even when automation is paused', async (t) => {
  const original = {
    pruneRetained: opportunityStore.pruneRetained,
    acquireAutomationLock: seenStore.acquireAutomationLock,
    releaseAutomationLock: seenStore.releaseAutomationLock,
    get: settingsStore.get,
    set: settingsStore.set,
  };
  t.after(() => {
    opportunityStore.pruneRetained = original.pruneRetained;
    seenStore.acquireAutomationLock = original.acquireAutomationLock;
    seenStore.releaseAutomationLock = original.releaseAutomationLock;
    settingsStore.get = original.get;
    settingsStore.set = original.set;
  });

  let pruneCalls = 0;
  opportunityStore.pruneRetained = async () => { pruneCalls++; return 0; };
  seenStore.acquireAutomationLock = async () => true;
  seenStore.releaseAutomationLock = async () => {};
  settingsStore.get = async (key, fallback) => key === 'automation_enabled' ? false : fallback;
  settingsStore.set = async () => {};

  const result = await scheduler.tick('retention-test');
  assert.equal(result.reason, 'automation is paused');
  assert.equal(pruneCalls, 1);
});
