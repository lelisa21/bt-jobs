const test = require('node:test');
const assert = require('node:assert/strict');
const { deliverPost } = require('../src/jobs/post-delivery');

test('atomic per-listing delivery lease allows only one concurrent Telegram send', async () => {
  const rows = new Map();
  let deliveryOwner = null;
  const store = {
    async get(key) {
      const row = rows.get(key);
      return row ? { status: row.status, metadata: row } : null;
    },
    async mark(key, metadata) {
      rows.set(key, metadata);
    },
    async claimDelivery(_key, owner) {
      if (deliveryOwner && deliveryOwner !== owner) return false;
      deliveryOwner = owner;
      return true;
    },
    async releaseDelivery(_key, owner) {
      if (deliveryOwner === owner) deliveryOwner = null;
    },
  };
  let sends = 0;
  const sendPost = async () => ({ message_id: ++sends });
  const delivery = {
    store,
    sendPost,
    sourceKey: 'source',
    canonicalKey: 'canonical',
    title: 'Software Developer',
    sourceUrl: 'https://jobs.example/detail/123',
    messages: [{ text: 'Software Developer' }],
  };

  const results = await Promise.allSettled([deliverPost(delivery), deliverPost(delivery)]);

  assert.equal(sends, 1);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter((result) => result.status === 'rejected' && result.reason.code === 'DELIVERY_ALREADY_CLAIMED').length, 1);
});
