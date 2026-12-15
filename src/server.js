import cfg from './config.js';
import scheduler from './core/scheduler.js';
import appModule from './web/app.js';
const { createApp } = appModule;
import telegramModule from './integrations/telegram.js';
const { checkChannelAdmin, checkDirectChat } = telegramModule;
import authService from './auth/service.js';
import retryingInitializerModule from './core/retrying-initializer.js';
const { createRetryingInitializer } = retryingInitializerModule;

cfg.validate({
  needTelegram: cfg.postingEnabled,
  needGemini: false,
  needDm: cfg.postingEnabled && cfg.telegramDmEnabled,
  needDatabase: !cfg.dryRun,
  needTickToken: !cfg.dryRun,
  needAdmin: !cfg.dryRun,
});

let schedulerReady = cfg.dryRun;
const initialization = createRetryingInitializer({
  initialize: async () => {
    await authService.seedAdmin();
    await scheduler.initialize();
  },
  start: () => scheduler.start(),
  onReady: () => {
    schedulerReady = true;
    console.log('Scheduler initialization completed.');
  },
  onError: (error) => {
    schedulerReady = false;
    console.error(`Scheduler initialization failed; retrying: ${error.message}`);
  },
});
const app = createApp({ scheduler, isReady: () => schedulerReady });
const server = app.listen(cfg.port, cfg.host, () => {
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
  if (!cfg.dryRun) initialization.start();
});

let closing = false;
async function close(signal) {
  if (closing) return;
  closing = true;
  schedulerReady = false;
  initialization.stop();
  console.log(`${signal} received; draining scheduler and closing HTTP server.`);
  const hardStop = setTimeout(() => process.exit(1), 9500);
  hardStop.unref?.();
  const drained = await scheduler.shutdown(9000);
  if (!drained) console.error('Scheduler did not drain within 9 seconds; exiting before the platform deadline.');
  await new Promise((resolve) => server.close(resolve));
  clearTimeout(hardStop);
  process.exit(drained ? 0 : 1);
}
process.on('SIGTERM', () => close('SIGTERM'));
process.on('SIGINT', () => close('SIGINT'));
