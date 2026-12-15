import cfg from '../src/config.js';
import pipelineModule from '../src/jobs/pipeline.js';
const { runOnce } = pipelineModule;
import scheduler from '../src/core/scheduler.js';

(async () => {
  cfg.validate({
    needTelegram: cfg.postingEnabled,
    needGemini: false,
    needAdmin: false,
    needDm: cfg.postingEnabled && cfg.telegramDmEnabled,
    needDatabase: !cfg.dryRun,
  });

  let stats;
  if (cfg.dryRun) {
    stats = await runOnce('cli-preview');
  } else {
    await scheduler.initialize();
    stats = await scheduler.tick('cli');
  }
  console.log(JSON.stringify(stats, null, 2));
  if (stats.errors && stats.errors.length) {
    process.exitCode = 1;
  }
})().catch((err) => {
  console.error(`Scheduled automation failed: ${err.message}`);
  process.exitCode = 1;
});
