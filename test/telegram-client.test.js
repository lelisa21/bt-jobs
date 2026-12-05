const test = require('node:test');
const assert = require('node:assert/strict');
const { createTelegramClient } = require('../src/integrations/telegram');

test('Telegram sender uses grammY HTML delivery and can enable link previews for queued posts', async () => {
  const requests = [];
  const client = createTelegramClient({
    botToken: '123456:test-token',
    channelId: '@BikatTech',
  }, async (url, options) => {
    requests.push({ url, options });
    return new Response(JSON.stringify({
      ok: true,
      result: { message_id: requests.length, date: 1, chat: { id: -1001, type: 'channel' }, text: 'Post' },
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  await client.sendPost({ text: '<b>Post</b>', disableWebPagePreview: false });
  await client.sendPost({ text: '<b>Post</b>' });

  const enabled = JSON.parse(requests[0].options.body);
  const defaulted = JSON.parse(requests[1].options.body);
  assert.equal(enabled.parse_mode, 'HTML');
  assert.deepEqual(enabled.link_preview_options, { is_disabled: false });
  assert.deepEqual(defaulted.link_preview_options, { is_disabled: true });
});
