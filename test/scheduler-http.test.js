const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/web/app');

test('health is process-only and the tick endpoint requires its bearer token', async (t) => {
  let ticks = 0;
  const app = createApp({
    settings: { tickToken: 'test-token', dryRun: false, postingEnabled: false },
    scheduler: { tick: async () => { ticks++; return {}; } },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const denied = await fetch(`${base}/api/tick`, { method: 'POST' });
  assert.equal(denied.status, 401);
  const accepted = await fetch(`${base}/api/tick`, { method: 'POST', headers: { Authorization: 'Bearer test-token' } });
  assert.equal(accepted.status, 202);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ticks, 1);
});
