const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPost, TELEGRAM_MESSAGE_LIMIT } = require('../src/presentation/telegram-post');

test('splits long source content without truncating it and keeps messages HTML-safe', () => {
  const longRequirement = `Requirement details ${'complete source wording '.repeat(190)} END-OF-REQUIREMENT`;
  const longResponsibility = `Responsibility details ${'complete source wording '.repeat(190)} END-OF-RESPONSIBILITY`;
  const post = buildPost({
    title: 'Senior Software Engineer',
    company: 'Example Company',
    overview: `Opening ${'description '.repeat(800)} OVERVIEW-END`,
    requirements: [longRequirement],
    responsibilities: [longResponsibility],
    apply: { instructions: 'Submit through the application form.' },
  }, {
    url: 'https://jobs.example/detail/123',
  });

  assert.ok(post.messages.length > 1);
  for (const message of post.messages) {
    assert.ok(message.text.length <= TELEGRAM_MESSAGE_LIMIT);
    assert.equal((message.text.match(/<b>/g) || []).length, (message.text.match(/<\/b>/g) || []).length);
  }
  const joined = post.messages.map((message) => message.text).join('\n');
  assert.match(joined, /OVERVIEW-END/);
  assert.match(joined, /END-OF-REQUIREMENT/);
  assert.match(joined, /END-OF-RESPONSIBILITY/);
});

test('puts the source application URL button on the How to Apply message, not the details URL', () => {
  const post = buildPost({
    title: 'Software Developer',
    apply: {
      url: 'https://jobs.example/apply/123',
      instructions: 'Complete the application form online.',
    },
  }, {
    url: 'https://jobs.example/job/123',
  });
  const buttonMessages = post.messages.filter((message) => message.buttons);

  assert.equal(buttonMessages.length, 1);
  assert.match(buttonMessages[0].text, /How to Apply/);
  assert.deepEqual(buttonMessages[0].buttons.inline_keyboard[0].map((button) => button.url), [
    'https://jobs.example/apply/123',
    'https://jobs.example/job/123',
  ]);
});

test('labels the final How to Apply continuation when instructions need several messages', () => {
  const post = buildPost({
    title: 'Software Developer',
    apply: {
      url: 'https://jobs.example/apply/123',
      instructions: `Application instructions ${'complete instruction text '.repeat(450)} INSTRUCTIONS-END`,
    },
  }, {
    url: 'https://jobs.example/job/123',
  });
  const buttonMessages = post.messages.filter((message) => message.buttons);

  assert.equal(buttonMessages.length, 1);
  assert.match(buttonMessages[0].text, /How to Apply \(continued\)/);
  assert.match(buttonMessages[0].text, /INSTRUCTIONS-END/);
});

test('does not present the details URL as a direct application link', () => {
  const post = buildPost({
    title: 'Software Developer',
    apply: { url: 'https://jobs.example/job/123' },
  }, {
    url: 'https://jobs.example/job/123',
  });

  assert.deepEqual(post.messages[0].buttons.inline_keyboard[0], [
    { text: 'Job Details', url: 'https://jobs.example/job/123' },
  ]);
});
