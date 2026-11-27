const cfg = require('../config');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createTelegramClient(settings = cfg, baseFetch = fetch) {
  if (!settings.botToken) throw new Error('TELEGRAM_BOT_TOKEN is required');
  const baseUrl = `https://api.telegram.org/bot${settings.botToken}`;

  async function api(method, body = {}) {
    let lastError;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const res = await baseFetch(`${baseUrl}/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(20000),
        });
        const data = await res.json().catch(() => ({}));
        if (data.ok) return data.result;
        const retryAfter = Number(data.parameters && data.parameters.retry_after) || 5;
        if (data.error_code === 429) {
          await sleep((retryAfter + 1) * 1000);
          continue;
        }
        if (data.error_code >= 500) {
          await sleep(5000 * (attempt + 1));
          continue;
        }
        throw new Error(`Telegram ${data.error_code || res.status}: ${data.description || 'request failed'}`);
      } catch (err) {
        lastError = err;
        if (err && err.type === 'AbortError') await sleep(3000 * (attempt + 1));
        else if (/fetch failed|network|ECONN|ENOTFOUND|ETIMEDOUT/i.test(err.message)) {
          await sleep(3000 * (attempt + 1));
        } else throw err;
      }
    }
    throw new Error(`Telegram API failed after retries: ${lastError && lastError.message}`);
  }

  async function getChat() {
    return api('getChat', { chat_id: settings.channelId });
  }

  async function getBot() {
    return api('getMe');
  }

  async function checkChannelAdmin() {
    const bot = await getBot();
    const chat = await getChat();
    let member = null;
    let administratorList = null;
    try {
      administratorList = await api('getChatAdministrators', { chat_id: settings.channelId });
      member = administratorList.find((entry) => entry.user && entry.user.id === bot.id);
    } catch (err) {
      try {
        member = await api('getChatMember', { chat_id: settings.channelId, user_id: bot.id });
      } catch (memberErr) {
        throw new Error(`Bot @${bot.username || bot.id} could not be verified as an administrator of ${chat.title || settings.channelId}. Remove and re-add the bot with Post Messages permission, then retry.`);
      }
    }
    if (!member) {
      throw new Error(`Bot @${bot.username || bot.id} is not an administrator of ${chat.title || settings.channelId}`);
    }
    if (member.status === 'administrator' && member.can_post_messages === false) {
      throw new Error(`Bot cannot post messages to ${chat.title || settings.channelId}`);
    }
    return { bot, chat, member };
  }

  async function sendPost({ text, buttons, html = true }) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Telegram message text is empty');
    if (text.length > 4096) throw new Error(`Telegram message is ${text.length} characters; maximum is 4096`);
    const body = {
      chat_id: settings.channelId,
      text,
      disable_web_page_preview: true,
    };
    if (html) body.parse_mode = 'HTML';
    if (buttons) body.reply_markup = buttons;
    return api('sendMessage', body);
  }

  return { api, getBot, getChat, checkChannelAdmin, sendPost };
}

let defaultClient;
function getDefaultClient() {
  if (!defaultClient) defaultClient = createTelegramClient();
  return defaultClient;
}

/**
 * @param {object} p
 * @param {string} p.text
 * @param {object} [p.buttons]   Telegram inline_keyboard markup
 * @param {boolean} [p.html]     parse as HTML (default true)
 */
module.exports = {
  createTelegramClient,
  sendPost: (payload) => getDefaultClient().sendPost(payload),
  checkChannelAdmin: () => getDefaultClient().checkChannelAdmin(),
};
