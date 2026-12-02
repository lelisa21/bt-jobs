const crypto = require('crypto');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeMessages(messages, text, buttons) {
  if (Array.isArray(messages) && messages.length) {
    return messages.map((message) => ({
      text: message.text,
      ...(message.buttons ? { buttons: message.buttons } : {}),
    }));
  }
  if (typeof text === 'string') return [{ text, ...(buttons ? { buttons } : {}) }];
  throw new Error('Telegram delivery requires one or more rendered messages');
}

function responseFromIds(ids) {
  return ids.map((message_id) => ({ message_id }));
}

async function sendSequence({ messages, sentCount, messageIds, chatId, channelChatId, sendPost, onProgress, minIntervalMs = 0 }) {
  const ids = [...(messageIds || [])];
  const start = Math.max(0, Math.min(Number(sentCount) || 0, messages.length));
  for (let index = start; index < messages.length; index++) {
    if (index > start && minIntervalMs) await sleep(minIntervalMs);
    const response = await sendPost({ ...messages[index], ...(chatId ? { chatId } : channelChatId ? { chatId: channelChatId } : {}) });
    ids[index] = response && response.message_id || null;
    await onProgress(index + 1, ids);
  }
  return ids;
}

async function deliverPostClaimed({
  store,
  sendPost,
  sourceKey,
  canonicalKey,
  title,
  sourceUrl,
  messages,
  text,
  buttons,
  dmChatId,
  channelChatId,
  renewDelivery,
}) {
  const existing = await store.get(sourceKey);
  if (existing && existing.status === 'needs_review') {
    throw new Error('This Telegram send has an ambiguous outcome and needs review before retrying');
  }
  const previous = existing && existing.metadata || {};
  if (existing && ['posted', 'channel-posted-dm-pending'].includes(existing.status)) {
    const channelMessages = responseFromIds(previous.channelMessageIds || [previous.channelMessageId].filter(Boolean));
    return {
      alreadyDelivered: true,
      channelMessage: channelMessages[0] || null,
      channelMessages,
      dmMessage: null,
      dmMessages: responseFromIds(previous.dmMessageIds || []),
      dmError: existing.status === 'channel-posted-dm-pending' ? new Error('Private delivery remains pending') : null,
    };
  }
  const resumingChannel = existing && existing.status === 'channel-posting' &&
    Array.isArray(previous.deliveryMessages) && previous.deliveryMessages.length;
  const channelMessages = normalizeMessages(
    resumingChannel ? previous.deliveryMessages : messages,
    text,
    buttons
  );
  const savedCanonicalKey = resumingChannel ? previous.canonicalKey : canonicalKey;
  const shouldSendDm = Boolean(dmChatId) &&
    (!resumingChannel || previous.dmRequested !== false);
  const intendedDmMessages = resumingChannel && Array.isArray(previous.dmMessages)
    ? previous.dmMessages
    : channelMessages;
  let channelMessageIds = resumingChannel ? previous.channelMessageIds || [] : [];
  let channelSentCount = resumingChannel ? previous.channelSentCount || 0 : 0;
  const state = {
    title,
    sourceUrl,
    canonicalKey: savedCanonicalKey,
    deliveryMessages: channelMessages,
    channelSentCount,
    channelMessageIds,
    dmRequested: resumingChannel ? previous.dmRequested !== false : Boolean(dmChatId),
    dmMessages: intendedDmMessages,
  };

  if (!resumingChannel) {
    await store.mark(sourceKey, { status: 'channel-posting', ...state });
    if (savedCanonicalKey) {
      await store.mark(savedCanonicalKey, {
        status: 'channel-posting',
        title,
        sourceKey,
        sourceUrl,
      });
    }
  }

  try {
    channelMessageIds = await sendSequence({
      messages: channelMessages,
      sentCount: channelSentCount,
      messageIds: channelMessageIds,
      sendPost,
      channelChatId,
      minIntervalMs: channelChatId ? 3000 : 0,
      onProgress: async (sent, ids) => {
        channelSentCount = sent;
        channelMessageIds = ids;
        await store.mark(sourceKey, {
          status: 'channel-posting',
          ...state,
          channelSentCount: sent,
          channelMessageIds: ids,
          channelMessageId: ids[0],
        });
        if (renewDelivery && !await renewDelivery()) throw new Error('Telegram delivery lease was lost during channel send');
      },
    });
  } catch (error) {
    if (error.ambiguous) {
      const reviewState = {
        status: 'needs_review',
        ...state,
        channelSentCount,
        channelMessageIds,
        channelMessageId: channelMessageIds[0] || null,
        lastError: error.message,
      };
      await store.mark(sourceKey, reviewState);
      if (savedCanonicalKey) await store.mark(savedCanonicalKey, { status: 'needs_review', title, sourceKey, sourceUrl, lastError: error.message });
    }
    throw error;
  }

  if (savedCanonicalKey) {
    await store.mark(savedCanonicalKey, { status: 'posted', title });
  }
  const channelMessagesSent = responseFromIds(channelMessageIds);
  const channelMessage = channelMessagesSent[0] || null;
  const dmMessageIds = resumingChannel ? previous.dmMessageIds || [] : [];
  const dmSentCount = resumingChannel ? previous.dmSentCount || 0 : 0;

  if (!shouldSendDm) {
    const dmExpected = resumingChannel && previous.dmRequested !== false;
    const dmError = dmExpected
      ? new Error('Private delivery is pending because TELEGRAM_DM_CHAT_ID is not configured')
      : null;
    await store.mark(sourceKey, {
      status: dmExpected ? 'channel-posted-dm-pending' : 'posted',
      ...state,
      channelSentCount: channelMessages.length,
      channelMessageIds,
      channelMessageId: channelMessage && channelMessage.message_id,
      dmPending: Boolean(dmError),
      dmMessages: intendedDmMessages,
      dmSentCount,
      dmMessageIds,
      dmText: intendedDmMessages[0] && intendedDmMessages[0].text,
      dmButtons: intendedDmMessages[0] && intendedDmMessages[0].buttons,
    });
    return {
      channelMessage,
      channelMessages: channelMessagesSent,
      dmMessage: null,
      dmMessages: [],
      dmError,
    };
  }

  const dmState = {
    status: 'channel-posted-dm-pending',
    ...state,
    channelSentCount: channelMessages.length,
    channelMessageIds,
    channelMessageId: channelMessage && channelMessage.message_id,
    dmPending: true,
    dmMessages: intendedDmMessages,
    dmSentCount,
    dmMessageIds,
    dmText: intendedDmMessages[0] && intendedDmMessages[0].text,
    dmButtons: intendedDmMessages[0] && intendedDmMessages[0].buttons,
  };
  await store.mark(sourceKey, dmState);

  try {
    const completedDmIds = await sendSequence({
      messages: intendedDmMessages,
      sentCount: dmSentCount,
      messageIds: dmMessageIds,
      chatId: dmChatId,
      sendPost,
      minIntervalMs: 3000,
      onProgress: async (sent, ids) => {
        await store.mark(sourceKey, {
          ...dmState,
          dmSentCount: sent,
          dmMessageIds: ids,
          dmMessageId: ids[0],
        });
        if (renewDelivery && !await renewDelivery()) throw new Error('Telegram delivery lease was lost during private send');
      },
    });
    const dmMessagesSent = responseFromIds(completedDmIds);
    const dmMessage = dmMessagesSent[0] || null;
    await store.mark(sourceKey, {
      ...dmState,
      status: 'posted',
      dmPending: false,
      dmSentCount: intendedDmMessages.length,
      dmMessageIds: completedDmIds,
      dmMessageId: dmMessage && dmMessage.message_id,
    });
    return {
      channelMessage,
      channelMessages: channelMessagesSent,
      dmMessage,
      dmMessages: dmMessagesSent,
      dmError: null,
    };
  } catch (dmError) {
    return {
      channelMessage,
      channelMessages: channelMessagesSent,
      dmMessage: null,
      dmMessages: responseFromIds(dmMessageIds),
      dmError,
    };
  }
}

async function deliverPost(options) {
  const { store, sourceKey } = options;
  if (!store || typeof store.claimDelivery !== 'function' || typeof store.releaseDelivery !== 'function') {
    throw new Error('Telegram delivery requires an atomic delivery-claim store');
  }
  const owner = `${process.pid}:${crypto.randomUUID()}`;
  const claimed = await store.claimDelivery(sourceKey, owner);
  if (!claimed) {
    const error = new Error('Another worker is already delivering this listing');
    error.code = 'DELIVERY_ALREADY_CLAIMED';
    throw error;
  }
  try {
    return await deliverPostClaimed({
      ...options,
      renewDelivery: () => store.claimDelivery(sourceKey, owner, 1800),
    });
  } finally {
    await store.releaseDelivery(sourceKey, owner);
  }
}

async function retryPendingChannelPosts({ store, sendPost, dmChatId }) {
  const delivered = [];
  const failures = [];

  for (const { key, entry } of await store.pendingChannelPosts()) {
    try {
      const delivery = await deliverPost({
        store,
        sendPost,
        sourceKey: key,
        canonicalKey: entry.canonicalKey,
        title: entry.title,
        sourceUrl: entry.sourceUrl,
        messages: entry.deliveryMessages,
        dmChatId,
      });
      delivered.push({ key, entry, delivery });
      if (delivery.dmError) failures.push({ key, entry, error: delivery.dmError });
    } catch (error) {
      failures.push({ key, entry, error });
    }
  }

  return { delivered, failures };
}

async function retryPendingDirectMessages({ store, sendPost, dmChatId, limit = Infinity }) {
  if (!dmChatId || !/^\d+$/.test(String(dmChatId))) {
    throw new Error('A numeric TELEGRAM_DM_CHAT_ID is required to retry private deliveries');
  }

  const delivered = [];
  const failures = [];

  for (const { key, entry } of (await store.pendingDirectMessages()).slice(0, Math.max(1, Number(limit) || 1))) {
    try {
      const messages = normalizeMessages(entry.dmMessages, entry.dmText, entry.dmButtons);
      const messageIds = entry.dmMessageIds || [];
      const dmState = {
        ...entry,
        status: 'channel-posted-dm-pending',
        dmPending: true,
        dmMessages: messages,
        dmText: messages[0] && messages[0].text,
        dmButtons: messages[0] && messages[0].buttons,
      };
      const completedIds = await sendSequence({
        messages,
        sentCount: entry.dmSentCount || 0,
        messageIds,
        chatId: dmChatId,
        sendPost,
        minIntervalMs: 3000,
        onProgress: async (sent, ids) => {
          await store.mark(key, {
            ...dmState,
            dmSentCount: sent,
            dmMessageIds: ids,
            dmMessageId: ids[0],
          });
        },
      });
      const sentMessages = responseFromIds(completedIds);
      const message = sentMessages[0] || null;
      await store.mark(key, {
        ...dmState,
        status: 'posted',
        dmPending: false,
        dmSentCount: messages.length,
        dmMessageIds: completedIds,
        dmMessageId: message && message.message_id,
      });
      delivered.push({ key, entry, message, messages: sentMessages });
    } catch (error) {
      failures.push({ key, entry, error });
    }
  }

  return { delivered, failures };
}

module.exports = {
  deliverPost,
  retryPendingChannelPosts,
  retryPendingDirectMessages,
};
