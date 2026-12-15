import test from 'node:test';
import assert from 'node:assert/strict';
import appModule from '../src/web/app.js';
const { createApp } = appModule;

test('health is process-only and the tick endpoint requires its bearer token', async (t) => {
  let ticks = 0;
  let ready = false;
  const app = createApp({
    settings: { tickToken: 'test-token', dryRun: false, postingEnabled: false },
    scheduler: { tick: async () => { ticks++; return {}; } },
    isReady: () => ready,
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const readiness = await fetch(`${base}/ready`);
  assert.equal(readiness.status, 503);
  assert.deepEqual(await readiness.json(), { ok: false, ready: false, status: 'initializing' });

  const denied = await fetch(`${base}/api/tick`, { method: 'POST' });
  assert.equal(denied.status, 401);
  const unavailable = await fetch(`${base}/api/tick`, { method: 'POST', headers: { Authorization: 'Bearer test-token' } });
  assert.equal(unavailable.status, 503);
  assert.equal(ticks, 0);

  ready = true;
  const readyResponse = await fetch(`${base}/ready`);
  assert.equal(readyResponse.status, 200);
  assert.deepEqual(await readyResponse.json(), { ok: true, ready: true });
  const accepted = await fetch(`${base}/api/tick`, { method: 'POST', headers: { Authorization: 'Bearer test-token' } });
  assert.equal(accepted.status, 202);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ticks, 1);
});
