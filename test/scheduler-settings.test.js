const test = require('node:test');
const assert = require('node:assert/strict');
const cfg = require('../src/config');
const settingsStore = require('../src/storage/settings-store');
const queueStore = require('../src/storage/publish-queue-store');
const sourceStore = require('../src/storage/source-store');
const scheduler = require('../src/core/scheduler');

test('scheduler restores the saved maximum posts-per-run setting during initialization', async (t) => {
  const originals = {
    settingsGet: settingsStore.get,
    ensureConfiguredChannel: queueStore.ensureConfiguredChannel,
    seedFromFile: sourceStore.seedFromFile,
    config: {
      dryRun: cfg.dryRun,
      postingEnabled: cfg.postingEnabled,
      maxPostsPerRun: cfg.maxPostsPerRun,
      geminiEnabled: cfg.geminiEnabled,
      geminiKey: cfg.geminiKey,
      openRouterApiKey: cfg.openRouterApiKey,
      geminiModel: cfg.geminiModel,
      openRouterModel: cfg.openRouterModel,
      openRouterEnabled: cfg.openRouterEnabled,
    },
  };
  t.after(() => {
    settingsStore.get = originals.settingsGet;
    queueStore.ensureConfiguredChannel = originals.ensureConfiguredChannel;
    sourceStore.seedFromFile = originals.seedFromFile;
    Object.assign(cfg, originals.config);
  });

  const heartbeat = new Date().toISOString();
  settingsStore.get = async (key, fallback) => {
    if (key === 'scheduler_heartbeat') return heartbeat;
    if (key === 'max_posts_per_run') return 2;
    return fallback;
  };
  queueStore.ensureConfiguredChannel = async () => null;
  sourceStore.seedFromFile = async () => ({ inserted: 0 });

  await scheduler.initialize();

  assert.equal(cfg.maxPostsPerRun, 2);
});
