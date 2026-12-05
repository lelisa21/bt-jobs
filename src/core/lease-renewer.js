const { performance } = require('node:perf_hooks');

function startLeaseRenewal({ renew, leaseSeconds, onLost = () => {}, intervalMs = null }) {
  if (typeof renew !== 'function') throw new Error('A lease renewal function is required');
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 60 || leaseSeconds > 3600) {
    throw new Error('leaseSeconds must be an integer between 60 and 3600');
  }

  const renewalIntervalMs = intervalMs === null ? Math.floor(leaseSeconds * 1000 / 3) : intervalMs;
  if (!Number.isInteger(renewalIntervalMs) || renewalIntervalMs < 1 || renewalIntervalMs >= leaseSeconds * 1000) {
    throw new Error('intervalMs must be a positive integer shorter than the lease');
  }
  const validityMs = leaseSeconds * 1000 - Math.min(60_000, leaseSeconds * 100);

  let stopped = false;
  let lostError = null;
  let renewalPromise = null;
  let timer;
  let validUntil = performance.now() + validityMs;

  const markLost = (error) => {
    if (lostError) return;
    lostError = error instanceof Error ? error : new Error(String(error));
    clearInterval(timer);
    onLost(lostError);
  };

  timer = setInterval(() => {
    if (stopped || lostError || renewalPromise) return;
    const expiresAt = validUntil;
    renewalPromise = (async () => {
      const held = await renew();
      if (lostError) return;
      if (!held) throw new Error('Database lock ownership was lost');
      if (performance.now() >= expiresAt) throw new Error('Database lock renewal completed after the lease expired');
      validUntil = performance.now() + validityMs;
    })()
      .catch(markLost)
      .finally(() => { renewalPromise = null; });
  }, renewalIntervalMs);
  timer.unref?.();

  return {
    assertHeld() {
      if (!lostError && performance.now() >= validUntil) {
        markLost(new Error('Database lock lease expired before renewal was confirmed'));
      }
      if (lostError) throw new Error(`Database lock renewal failed: ${lostError.message}`, { cause: lostError });
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      if (renewalPromise) await renewalPromise;
    },
  };
}

module.exports = { startLeaseRenewal };
