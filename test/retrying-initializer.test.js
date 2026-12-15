import test from 'node:test';
import assert from 'node:assert/strict';
import retryingInitializerModule from '../src/core/retrying-initializer.js';
const { createRetryingInitializer } = retryingInitializerModule;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('initializer retries a transient failure and starts only after successful initialization', async (t) => {
  let attempts = 0;
  let starts = 0;
  let ready = 0;
  const errors = [];
  let markReady;
  const readySignal = new Promise((resolve) => { markReady = resolve; });
  const initializer = createRetryingInitializer({
    initialize: async () => {
      attempts++;
      if (attempts === 1) throw new Error('database temporarily unavailable');
    },
    start: () => { starts++; },
    onReady: () => { ready++; markReady(); },
    onError: (error) => errors.push(error.message),
    initialDelayMs: 5,
    maxDelayMs: 10,
  });
  t.after(() => initializer.stop());

  assert.equal(await initializer.start(), false);
  assert.deepEqual(errors, ['database temporarily unavailable']);
  await Promise.race([
    readySignal,
    wait(1000).then(() => { throw new Error('initializer did not retry'); }),
  ]);

  assert.equal(attempts, 2);
  assert.equal(starts, 1);
  assert.equal(ready, 1);
});

test('stopping the initializer cancels scheduled retries', async (t) => {
  let attempts = 0;
  let starts = 0;
  const initializer = createRetryingInitializer({
    initialize: async () => {
      attempts++;
      throw new Error('database unavailable');
    },
    start: () => { starts++; },
    onError: () => {},
    initialDelayMs: 20,
    maxDelayMs: 20,
  });

  await initializer.start();
  initializer.stop();
  await wait(30);

  assert.equal(attempts, 1);
  assert.equal(starts, 0);
  t.after(() => initializer.stop());
});
