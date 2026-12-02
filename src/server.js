const cfg = require('./config');
const scheduler = require('./core/scheduler');
const { createApp } = require('./web/app');
const { checkChannelAdmin, checkDirectChat } = require('./integrations/telegram');
const authService = require('./auth/service');

cfg.validate({
  needTelegram: cfg.postingEnabled,
  needGemini: false,
  needDm: cfg.postingEnabled && cfg.telegramDmEnabled,
  needDatabase: !cfg.dryRun,
  needTickToken: !cfg.dryRun,
  needAdmin: !cfg.dryRun,
});

const app = createApp({ scheduler });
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
  if (!cfg.dryRun) authService.seedAdmin().then(() => scheduler.initialize()).then(() => scheduler.start()).catch((error) => {
    console.error(`Scheduler initialization failed: ${error.message}`);
  });
});
