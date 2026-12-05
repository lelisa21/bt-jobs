function createRetryingInitializer({
  initialize,
  start,
  onReady = () => {},
  onError,
  initialDelayMs = 5000,
  maxDelayMs = 60_000,
}) {
  if (typeof initialize !== 'function' || typeof start !== 'function' || typeof onError !== 'function') {
    throw new TypeError('initialize, start, and onError callbacks are required');
  }

  let stopped = false;
  let retryTimer = null;
  let inFlight = null;
  let retryDelayMs = initialDelayMs;

  async function attempt() {
    if (stopped) return false;
    if (inFlight) return inFlight;

    inFlight = (async () => {
      try {
        await initialize();
        if (stopped) return false;
        start();
        onReady();
        retryDelayMs = initialDelayMs;
        return true;
      } catch (error) {
        onError(error);
        if (!stopped) {
          const delay = retryDelayMs;
          retryDelayMs = Math.min(retryDelayMs * 2, maxDelayMs);
          retryTimer = setTimeout(() => {
            retryTimer = null;
            attempt();
          }, delay);
          retryTimer.unref?.();
        }
        return false;
      }
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function stop() {
    stopped = true;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  }

  return { start: attempt, stop };
}

module.exports = { createRetryingInitializer };
