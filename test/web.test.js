const assert = require('node:assert/strict');
const { once } = require('node:events');
const { after, before, test } = require('node:test');
const { createApp } = require('../src/web/app');

const app = createApp({
  settings: {
    adminUser: 'test-admin',
    adminPassword: 'local-test-password',
    channelId: '@test-channel',
    intervalHours: 3,
    dryRun: false,
    postingEnabled: false,
  },
  pipeline: {
    runOnce: async () => ({}),
    getLastRun: () => null,
    isRunning: () => false,
  },
  sendTelegramPost: async () => ({}),
});

let server;
let baseUrl;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

test('serves the public portal and its versioned catalog without authentication', async () => {
  const page = await fetch(baseUrl);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Find your next opportunity/);

  const response = await fetch(`${baseUrl}/data/jobs.json`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { version: 1, jobs: [] });
});

test('keeps admin routes authenticated and hides Telegram publishing in catalog-only mode', async () => {
  const denied = await fetch(`${baseUrl}/admin`);
  assert.equal(denied.status, 401);

  const authorization = 'Basic ' + Buffer.from('test-admin:local-test-password').toString('base64');
  const response = await fetch(`${baseUrl}/admin`, { headers: { authorization } });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Catalog-only mode is active/);

  const postResponse = await fetch(`${baseUrl}/post`, {
    method: 'POST',
    headers: {
      authorization,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'text=This+must+not+be+sent',
  });
  assert.equal(postResponse.status, 403);
});
