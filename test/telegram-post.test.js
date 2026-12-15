import test from 'node:test';
import assert from 'node:assert/strict';
import telegramPostModule from '../src/presentation/telegram-post.js';
const { buildPost, TELEGRAM_MESSAGE_LIMIT } = telegramPostModule;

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

test('puts View Details and Apply Here buttons on the How to Apply message', () => {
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
  assert.deepEqual(buttonMessages[0].buttons.inline_keyboard[0], [
    { text: 'View Details', url: 'https://jobs.example/job/123' },
    { text: 'Apply Here', url: 'https://jobs.example/apply/123' },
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

test('keeps both action buttons available when the source listing is the only application path', () => {
  const post = buildPost({
    title: 'Software Developer',
    apply: { url: 'https://jobs.example/job/123' },
  }, {
    url: 'https://jobs.example/job/123',
  });

  assert.deepEqual(post.messages[0].buttons.inline_keyboard[0], [
    { text: 'View Details', url: 'https://jobs.example/job/123' },
    { text: 'Apply Here', url: 'https://jobs.example/job/123' },
  ]);
  assert.match(post.messages[0].text, /Apply 👉 <a href="https:\/\/jobs\.example\/job\/123">Here<\/a>/);
});

test('renders a safely escaped inline application link alongside the action buttons', () => {
  const post = buildPost({
    title: 'Software Developer',
    apply: { url: 'https://jobs.example/apply/123?source=channel&team=engineering' },
  }, { url: 'https://jobs.example/job/123' });

  assert.match(post.messages[0].text, /Apply 👉 <a href="https:\/\/jobs\.example\/apply\/123\?source=channel&amp;team=engineering">Here<\/a>/);
  assert.deepEqual(post.messages[0].buttons.inline_keyboard[0].map((button) => button.text), ['View Details', 'Apply Here']);
});

test('uses the required job field and section order', () => {
  const post = buildPost({
    title: 'Software Developer',
    company: 'Example Co',
    location: 'Addis Ababa',
    job_type: 'Full-time',
    qualification: 'BSc Computer Science',
    experience: '3 years',
    vacancies: '2',
    deadline: '30 December 2026',
    overview: 'Build useful software.',
    responsibilities: ['Design systems', 'Review code'],
    requirements: ['JavaScript', 'Experience building web applications'],
    apply: { instructions: 'Email your application.' },
  }, { url: 'https://jobs.example/job/123' });
  const text = post.messages.map((message) => message.text).join('\n');
  assert.match(text, /^<b>💼 Software Developer<\/b>/);
  assert.match(text, /<b>🏢 Company:<\/b> Example Co/);
  assert.match(text, /<b>📍 Location:<\/b> Addis Ababa/);
  assert.match(text, /<b>💼 Job Type:<\/b> Full-time/);
  const order = [
    'Company:', 'Location:', 'Job Type:', 'Qualification:', 'Experience:', 'Vacancies:', 'Deadline:',
    'Job Overview', 'Key Responsibilities', 'Requirements', 'How to Apply',
  ].map((label) => text.indexOf(label));
  assert.ok(order.every((index) => index >= 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(text, /<b>Key Responsibilities<\/b>\n\n- Design systems\n- Review code/);
  assert.match(text, /<b>Requirements<\/b>\n\n- JavaScript\n- Experience building web applications/);
  assert.doesNotMatch(text, /Work Arrangement|Salary &amp; Benefits|<b>Published<\/b>/);
  assert.doesNotMatch(text, /Employment Type|About the Job/);
});

test('renders application email addresses as copyable code with the mailto subject', () => {
  const post = buildPost({
    title: 'Software Developer',
    apply: { emails: ['apply@example.org'], email_subject: 'Application for vacancy 12' },
  }, { url: 'https://jobs.example/job/123' });
  const text = post.messages.map((message) => message.text).join('\n');
  assert.match(text, /<code>apply@example\.org<\/code>/);
  assert.match(text, /<b>Email Subject:<\/b> Application for Software Developer/);
  assert.deepEqual(post.messages[0].buttons.inline_keyboard[0], [
    { text: 'View Details', url: 'https://jobs.example/job/123' },
    { text: 'Apply Here', url: 'https://jobs.example/job/123' },
  ]);
  assert.match(text, /Send your updated CV, cover letter, and educational credentials to:/);
});
