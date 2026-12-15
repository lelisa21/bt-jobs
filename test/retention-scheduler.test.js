import test from 'node:test';
import assert from 'node:assert/strict';
import opportunityStore from '../src/storage/opportunity-store.js';
import seenStore from '../src/storage/seen-store.js';
import settingsStore from '../src/storage/settings-store.js';
import scheduler from '../src/core/scheduler.js';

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
