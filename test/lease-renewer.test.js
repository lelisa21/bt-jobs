import test from 'node:test';
import assert from 'node:assert/strict';
import leaseRenewerModule from '../src/core/lease-renewer.js';
const { startLeaseRenewal } = leaseRenewerModule;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('lease renewer refreshes before expiry and stops cleanly', async () => {
  let renewals = 0;
  const renewal = startLeaseRenewal({
    renew: async () => { renewals++; return true; },
    leaseSeconds: 60,
    intervalMs: 10,
  });

  await wait(35);
  await renewal.stop();

  assert.ok(renewals >= 1);
  assert.doesNotThrow(() => renewal.assertHeld());
});

test('lease renewer reports lost ownership and makes the loss observable', async () => {
  let lostError = null;
  const renewal = startLeaseRenewal({
    renew: async () => false,
    leaseSeconds: 60,
    intervalMs: 10,
    onLost: (error) => { lostError = error; },
  });

  await wait(25);
  await renewal.stop();

  assert.match(lostError.message, /ownership was lost/);
  assert.throws(() => renewal.assertHeld(), /Database lock renewal failed/);
});
