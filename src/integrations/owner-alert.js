import cfg from '../config.js';
import telegramModule from './telegram.js';
const { sendPost } = telegramModule;
import settings from '../storage/settings-store.js';

async function alertOwner(message) {
  try {
    const configured = await settings.get('owner_alert_chat_id', null);
    const chatId = configured || cfg.telegramDmChatId;
    if (!chatId || !cfg.botToken) return false;
    await sendPost({ text: `[BikatTech automation] ${String(message).slice(0, 3500)}`, html: false, chatId });
    return true;
  } catch (error) {
    process.stderr.write(`[owner-alert] ${error.message}\n`);
    return false;
  }
}

export default { alertOwner };
