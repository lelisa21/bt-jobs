const cfg = require('../config');
const { sendPost } = require('./telegram');
const settings = require('../storage/settings-store');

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

module.exports = { alertOwner };
