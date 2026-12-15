import cfg from '../src/config.js';
import telegramModule from '../src/integrations/telegram.js';
const { createTelegramClient } = telegramModule;

(async () => {
  if (!cfg.botToken) throw new Error('Set TELEGRAM_BOT_TOKEN in .env');
  const telegram = createTelegramClient(cfg);
  const result = await telegram.checkChannelAdmin();
  if (result.chat.username && `@${result.chat.username}`.toLowerCase() !== cfg.channelHandle.toLowerCase()) {
    throw new Error(`CHANNEL_HANDLE ${cfg.channelHandle} does not match the configured channel @${result.chat.username}`);
  }
  console.log(`Bot: @${result.bot.username || result.bot.id}`);
  console.log(`Channel: ${result.chat.title || cfg.channelId}`);
  console.log(`Chat ID: ${result.chat.id}`);
  console.log(`Bot status: ${result.member.status}`);
  console.log(`Can post: ${result.member.status === 'creator' || result.member.can_post_messages !== false ? 'yes' : 'no'}`);
  if (cfg.telegramDmEnabled) {
    await telegram.checkDirectChat();
    console.log('Private Telegram chat: verified');
  }
})().catch((err) => {
  console.error(`Telegram preflight failed: ${err.message}`);
  process.exit(1);
});
