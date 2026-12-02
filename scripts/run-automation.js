const cfg = require('../src/config');
const { runOnce } = require('../src/jobs/pipeline');
const store = require('../src/storage/seen-store');

(async () => {
  if (!cfg.postingEnabled && !cfg.dryRun && !cfg.telegramDmEnabled) {
    console.log('Posting is disabled; skipping without consuming listings.');
    return;
  }

  cfg.validate({
    needTelegram: cfg.postingEnabled,
    needGemini: false,
    needAdmin: false,
    needDm: cfg.postingEnabled && cfg.telegramDmEnabled,
    needDatabase: !cfg.dryRun,
  });

  const pendingDms = cfg.dryRun ? [] : await store.pendingDirectMessages();

  cfg.validate({
    needTelegram: cfg.postingEnabled || pendingDms.length > 0,
    needGemini: false,
    needAdmin: false,
    needDm: pendingDms.length > 0 || (cfg.postingEnabled && cfg.telegramDmEnabled),
    needDatabase: !cfg.dryRun,
  });

  const stats = await runOnce('github-actions');
  console.log(JSON.stringify(stats, null, 2));
  if (stats.errors.length) {
    process.exitCode = 1;
  }
})().catch((err) => {
  console.error(`Scheduled automation failed: ${err.message}`);
  process.exitCode = 1;
});
