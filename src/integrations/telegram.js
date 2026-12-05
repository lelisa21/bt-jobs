const { Bot } = require('grammy');
const cfg = require('../config');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createTelegramClient(settings = cfg, baseFetch = fetch) {
  if (!settings.botToken) throw new Error('TELEGRAM_BOT_TOKEN is required');
  const bot = new Bot(settings.botToken, { client: { fetch: baseFetch } });

  async function request(operation) {
    let lastError;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        const status = Number(error.error_code || error.statusCode || 0);
        const retryAfter = Number(error.parameters && error.parameters.retry_after) || 5;
        if (status === 429) {
          await sleep((retryAfter + 1) * 1000);
          continue;
        }
        if (status >= 500 || /fetch failed|network|ECONN|ENOTFOUND|ETIMEDOUT/i.test(error.message)) {
          await sleep(5000 * (attempt + 1));
          continue;
        }
        throw new Error(`Telegram request failed: ${error.description || error.message}`, { cause: error });
      }
    }
    const failure = new Error(`Telegram request failed after retries: ${lastError && (lastError.description || lastError.message)}`, { cause: lastError });
    failure.ambiguous = Boolean(lastError && !Number(lastError.error_code || lastError.statusCode || lastError.response && lastError.response.status) &&
      /fetch failed|network|ECONN|ENOTFOUND|ETIMEDOUT|timed? ?out|socket hang up/i.test(lastError.message || ''));
    throw failure;
  }

  async function getBot() {
    return request(() => bot.api.getMe());
  }

  async function getChat(chatId = settings.channelId) {
    return request(() => bot.api.getChat(chatId));
  }

  async function checkChannelAdmin() {
    const bot = await getBot();
    const chat = await getChat();
    let member = null;
    let administratorList = null;
    try {
      administratorList = await request(() => botApi.getChatAdministrators(settings.channelId));
      member = administratorList.find((entry) => entry.user && entry.user.id === bot.id);
    } catch (err) {
      try {
        member = await request(() => botApi.getChatMember(settings.channelId, bot.id));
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

  async function checkDirectChat() {
    if (!settings.telegramDmChatId) throw new Error('TELEGRAM_DM_CHAT_ID is required to verify the private chat');
    if (!/^\d+$/.test(String(settings.telegramDmChatId))) {
      throw new Error('TELEGRAM_DM_CHAT_ID must be the numeric ID of a private Telegram chat');
    }
    const chat = await getChat(settings.telegramDmChatId);
    if (chat.type !== 'private') {
      throw new Error('TELEGRAM_DM_CHAT_ID must refer to a private Telegram chat');
    }
    return chat;
  }

  async function sendPost({ text, buttons, html = true, chatId = settings.channelId, disableWebPagePreview = true }) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Telegram message text is empty');
    if (text.length > 4096) throw new Error(`Telegram message is ${text.length} characters; maximum is 4096`);
    if (chatId === undefined || chatId === null || !String(chatId).trim()) {
      throw new Error('Telegram chat ID is required');
    }
    const options = { link_preview_options: { is_disabled: disableWebPagePreview } };
    if (html) options.parse_mode = 'HTML';
    if (buttons) options.reply_markup = buttons;
    return request(() => botApi.sendMessage(chatId, text, options));
  }

  async function editPost({ messageId, text, buttons, html = true, chatId = settings.channelId }) {
    if (!messageId) throw new Error('Telegram message ID is required');
    if (typeof text !== 'string' || !text.trim()) throw new Error('Telegram message text is empty');
    if (text.length > 4096) throw new Error(`Telegram message is ${text.length} characters; maximum is 4096`);
    if (chatId === undefined || chatId === null || !String(chatId).trim()) {
      throw new Error('Telegram chat ID is required');
    }
    const options = { link_preview_options: { is_disabled: true } };
    if (html) options.parse_mode = 'HTML';
    if (buttons) options.reply_markup = buttons;
    return request(() => botApi.editMessageText(chatId, messageId, text, options));
  }

  const botApi = bot.api;
  return { bot, getBot, getChat, checkChannelAdmin, checkDirectChat, sendPost, editPost };
}

let defaultClient;
function getDefaultClient() {
  if (!defaultClient) defaultClient = createTelegramClient();
  return defaultClient;
}
function resetDefaultClient() { defaultClient = null; }

/**
 * @param {object} p
 * @param {string} p.text
 * @param {object} [p.buttons]   Telegram inline_keyboard markup
 * @param {boolean} [p.html]     parse as HTML (default true)
 */
module.exports = {
  createTelegramClient,
  resetDefaultClient,
  sendPost: (payload) => getDefaultClient().sendPost(payload),
  checkChannelAdmin: () => getDefaultClient().checkChannelAdmin(),
  checkDirectChat: () => getDefaultClient().checkDirectChat(),
};
