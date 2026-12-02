const cfg = require('./config');
const cron = require('node-cron');
const { runOnce } = require('./jobs/pipeline');
const { createApp } = require('./web/app');
const { checkChannelAdmin, checkDirectChat } = require('./integrations/telegram');

cfg.validate({
  needTelegram: cfg.postingEnabled,
  needGemini: false,
  needDm: cfg.postingEnabled && cfg.telegramDmEnabled,
  needDatabase: !cfg.dryRun,
});

if (cfg.schedulerMode === 'node-cron' && !cron.validate(cfg.schedulerCron)) {
  throw new Error(`Invalid SCHEDULER_CRON expression: ${cfg.schedulerCron}`);
}

const app = createApp();
app.listen(cfg.port, cfg.host, () => {
  console.log(`BikatTech portal listening on http://${cfg.host}:${cfg.port} (scheduler=${cfg.schedulerMode}${cfg.dryRun ? ', DRY RUN' : ''}${cfg.postingEnabled ? ', Telegram enabled' : ', catalog only'})`);
  if (cfg.postingEnabled) {
    checkChannelAdmin().then((result) => {
      console.log(`Telegram channel verified: ${result.chat.title || cfg.channelId} (@${result.bot.username || result.bot.id})`);
      if (cfg.telegramDmEnabled) {
        return checkDirectChat().then(() => {
          console.log('Private Telegram chat verified.');
        });
      }
    }).catch((err) => {
      console.error(`Telegram preflight failed: ${err.message}`);
    });
  }
  if (cfg.schedulerMode === 'node-cron') {
    setTimeout(() => runOnce('startup').catch((error) => console.error(`Startup automation failed: ${error.message}`)), 10_000);
    cron.schedule(cfg.schedulerCron, () => {
      runOnce('node-cron').catch((error) => console.error(`Scheduled automation failed: ${error.message}`));
    }, { timezone: cfg.jobTimeZone });
  } else {
    console.log('Background scheduling is disabled here; GitHub Actions is the selected scheduler.');
  }
});
