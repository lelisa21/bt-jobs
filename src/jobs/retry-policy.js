const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

function retryAt(attempts, now = new Date()) {
  const index = Math.max(0, Math.min(Number(attempts || 1) - 1, RETRY_DELAYS_MS.length - 1));
  return new Date(now.getTime() + RETRY_DELAYS_MS[index]);
}

module.exports = { RETRY_DELAYS_MS, retryAt };
