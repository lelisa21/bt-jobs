import test from 'node:test';
import assert from 'node:assert/strict';
import postDeliveryModule from '../src/jobs/post-delivery.js';
const {
  deliverPost,
  retryPendingDirectMessages,
} = postDeliveryModule;

function createStore() {
  const rows = new Map();
  let deliveryOwner = null;
  return {
    rows,
    async claimDelivery(_key, owner) {
      if (deliveryOwner && deliveryOwner !== owner) return false;
      deliveryOwner = owner;
      return true;
    },
    async releaseDelivery(_key, owner) {
      if (deliveryOwner === owner) deliveryOwner = null;
    },
    async get(key) {
      const row = rows.get(key);
      return row ? { status: row.status, metadata: row } : null;
    },
    async mark(key, metadata) {
      rows.set(key, metadata);
    },
    async pendingDirectMessages() {
      return [...rows.entries()]
        .filter(([, row]) => row.dmPending)
        .map(([key, entry]) => ({ key, entry }));
    },
  };
}

test('resumes channel delivery from the first unsent part', async () => {
  const store = createStore();
  const messages = [{ text: 'Part one' }, { text: 'Part two' }];
  const sent = [];
  let shouldFail = true;
  const sendPost = async (message) => {
    sent.push(message.text);
    if (shouldFail && message.text === 'Part two') {
      shouldFail = false;
      throw new Error('temporary Telegram error');
    }
    return { message_id: sent.length };
  };

  await assert.rejects(deliverPost({
    store,
    sendPost,
    sourceKey: 'source',
    canonicalKey: 'canonical',
    title: 'Software Developer',
    sourceUrl: 'https://jobs.example/detail/123',
    messages,
  }), /temporary Telegram error/);
  assert.equal(store.rows.get('source').channelSentCount, 1);

  const result = await deliverPost({
    store,
    sendPost,
    sourceKey: 'source',
    canonicalKey: 'canonical',
    title: 'Software Developer',
    sourceUrl: 'https://jobs.example/detail/123',
    messages,
  });

  assert.deepEqual(sent, ['Part one', 'Part two', 'Part two']);
  assert.deepEqual(result.channelMessages.map((message) => message.message_id), [1, 3]);
  assert.equal(store.rows.get('source').status, 'posted');
  assert.equal(store.rows.get('canonical').status, 'posted');
});

test('resumes private multipart delivery without resending successful parts', async () => {
  const store = createStore();
  const sent = [];
  let failSecondDm = true;
  const sendPost = async (message) => {
    sent.push({ text: message.text, chatId: message.chatId });
    if (message.chatId && message.text === 'Part two' && failSecondDm) {
      failSecondDm = false;
      throw new Error('private chat temporarily unavailable');
    }
    return { message_id: sent.length };
  };
  const result = await deliverPost({
    store,
    sendPost,
    sourceKey: 'source',
    canonicalKey: 'canonical',
    title: 'Software Developer',
    sourceUrl: 'https://jobs.example/detail/123',
    messages: [
      { text: 'Part one' },
      { text: 'Part two', buttons: { inline_keyboard: [[{ text: 'Apply Here', url: 'https://jobs.example/apply/123' }]] } },
    ],
    dmChatId: '12345',
  });

  assert.match(result.dmError.message, /private chat/);
  assert.equal(store.rows.get('source').dmSentCount, 1);
  const retry = await retryPendingDirectMessages({ store, sendPost, dmChatId: '12345' });

  assert.equal(retry.delivered.length, 1);
  assert.deepEqual(sent.map((item) => item.chatId), [undefined, undefined, '12345', '12345', '12345']);
  assert.equal(sent.filter((item) => item.chatId && item.text === 'Part one').length, 1);
  assert.equal(store.rows.get('source').status, 'posted');
  assert.equal(store.rows.get('source').dmPending, false);
});

test('marks an ambiguous Telegram timeout for review and blocks automatic resend', async () => {
  const store = createStore();
  let sends = 0;
  const sendPost = async () => {
    sends++;
    const error = new Error('request timed out');
    error.ambiguous = true;
    throw error;
  };
  const delivery = {
    store,
    sendPost,
    sourceKey: 'source',
    canonicalKey: 'canonical',
    title: 'Software Developer',
    sourceUrl: 'https://jobs.example/detail/123',
    messages: [{ text: 'Software Developer' }],
  };

  await assert.rejects(deliverPost(delivery), /timed out/);
  assert.equal(store.rows.get('source').status, 'needs_review');
  await assert.rejects(deliverPost(delivery), /needs review/);
  assert.equal(sends, 1);
});
