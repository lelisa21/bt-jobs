const test = require('node:test');
const assert = require('node:assert/strict');
const { deliverPost } = require('../src/jobs/post-delivery');

test('reproduces duplicate channel sends when two deliveries claim the same listing concurrently', async () => {
  const rows = new Map();
  let initialReads = 0;
  let releaseReads;
  const bothReadsStarted = new Promise((resolve) => { releaseReads = resolve; });
  const store = {
    async get(key) {
      if (key === 'source') {
        initialReads++;
        if (initialReads === 2) releaseReads();
        await bothReadsStarted;
      }
      const row = rows.get(key);
      return row ? { status: row.status, metadata: row } : null;
    },
    async mark(key, metadata) {
      rows.set(key, metadata);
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

  await Promise.all([deliverPost(delivery), deliverPost(delivery)]);

  // This diagnostic test captures the Phase 0 race. Phase 1 should change this
  // assertion to one after adding an atomic claim before the Telegram send.
  assert.equal(sends, 2);
});
