const cfg = require('../src/config');
const { createTelegramClient } = require('../src/integrations/telegram');

(async () => {
  if (!cfg.botToken) throw new Error('Set TELEGRAM_BOT_TOKEN in .env');
  const telegram = createTelegramClient(cfg);
  const result = await telegram.checkChannelAdmin();
  console.log(`Bot: @${result.bot.username || result.bot.id}`);
  console.log(`Channel: ${result.chat.title || cfg.channelId}`);
  console.log(`Chat ID: ${result.chat.id}`);
  console.log(`Bot status: ${result.member.status}`);
  console.log(`Can post: ${result.member.status === 'creator' || result.member.can_post_messages !== false ? 'yes' : 'no'}`);
})().catch((err) => {
  console.error(`Channel check failed: ${err.message}`);
  process.exit(1);
});
