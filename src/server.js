const cfg = require('./config');
const { runOnce } = require('./jobs/pipeline');
const { createApp } = require('./web/app');
const { checkChannelAdmin } = require('./integrations/telegram');

cfg.validate({ needTelegram: cfg.postingEnabled });

const app = createApp();
app.listen(cfg.port, cfg.host, () => {
  console.log(`BikatTech portal listening on http://${cfg.host}:${cfg.port} (collection every ${cfg.intervalHours}h${cfg.dryRun ? ', DRY RUN' : ''}${cfg.postingEnabled ? ', Telegram enabled' : ', catalog only'})`);
  if (cfg.postingEnabled) {
    checkChannelAdmin().then((result) => {
      console.log(`Telegram channel verified: ${result.chat.title || cfg.channelId} (@${result.bot.username || result.bot.id})`);
    }).catch((err) => {
      console.error(`Telegram channel is not ready: ${err.message}`);
    });
  }
  setTimeout(() => runOnce('startup'), 10_000);
  setInterval(() => runOnce('schedule'), cfg.intervalHours * 3600 * 1000);
});
