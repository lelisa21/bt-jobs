const cfg = require('../src/config');
const { runOnce } = require('../src/jobs/pipeline');
const store = require('../src/storage/seen-store');

(async () => {
  const seedOnly = cfg.seedFirstRun && store.isEmpty() && !cfg.dryRun;

  if (!cfg.postingEnabled && !cfg.dryRun && !seedOnly) {
    console.log('Posting is disabled and first-run seeding is complete; skipping without consuming listings.');
    return;
  }

  cfg.validate({
    needTelegram: cfg.postingEnabled,
    needGemini: !seedOnly,
    needAdmin: false,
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
