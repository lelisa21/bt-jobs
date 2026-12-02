const test = require('node:test');
const assert = require('node:assert/strict');
const { buildOpportunityPost } = require('../src/presentation/telegram-post');

test('scholarship template follows its field order and includes application destination', () => {
  const rendered = buildOpportunityPost('scholarship', {
    title: 'Women in Tech Scholarship',
    provider: 'Example Foundation',
    location: 'Ethiopia / Undergraduate',
    funding: 'Tuition and stipend',
    eligibility: 'Women studying computer science',
    deadline: 'January 15, 2027',
    overview: 'Annual award for computing students.',
    required_documents: 'Transcript and CV',
    apply: { url: 'https://example.org/apply/scholarship' },
  }, { url: 'https://example.org/scholarship', source: 'Example' }, '@BikatTech');
  const text = rendered.messages.map((message) => message.text).join('\n');
  const expected = ['Women in Tech Scholarship', 'Provider:', 'Country / Level:', 'Funding &amp; Benefits:', 'Eligibility:', 'Deadline:', 'Overview', 'Required Documents', 'How to Apply'];
  const positions = expected.map((value) => text.indexOf(value));
  assert.ok(positions.every((position) => position >= 0));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  assert.ok(rendered.messages.some((message) => message.buttons && message.buttons.inline_keyboard[0][0].text === 'Apply Here'));
  assert.doesNotMatch(text, /N\/A/);
});

test('internship template renders copyable application email and both learning and requirements sections', () => {
  const rendered = buildOpportunityPost('internship', {
    title: 'Web Development Bootcamp',
    organisation: 'Example Lab',
    duration: '12 weeks',
    eligibility: 'Early-career applicants',
    overview: 'Practical training.',
    what_youll_learn: 'React and APIs',
    requirements: 'Basic HTML knowledge',
    apply: { emails: ['apply@example.org'], instructions: 'Email your CV.' },
  }, { url: 'https://example.org/bootcamp', source: 'Example' });
  const text = rendered.messages.map((message) => message.text).join('\n');
  assert.ok(text.indexOf("What You'll Learn") < text.indexOf('Requirements'));
  assert.match(text, /<code>apply@example\.org<\/code>/);
});

test('event, hackathon, and open-source templates render their category headings', () => {
  const item = { url: 'https://example.org/program', source: 'Example' };
  const samples = [
    ['event', { title: 'Developer Meetup', start_date: 'December 20', location: 'Online', overview: 'Community talks.' }, 'How to Register'],
    ['hackathon', { title: 'AI Hackathon', start_date: 'December 20', team_size: '2-4', overview: 'Build an AI prototype.' }, 'How to Register'],
    ['opensource', { title: 'Open Source Mentorship', organisation: 'Example Org', overview: 'Mentorship program.' }, 'How to Apply'],
  ];
  for (const [category, data, heading] of samples) {
    const rendered = buildOpportunityPost(category, data, item);
    assert.ok(rendered.messages.some((message) => message.text.includes(heading)), `${category} should include ${heading}`);
  }
});

test('category templates split escaped long text under Telegram limits', () => {
  const rendered = buildOpportunityPost('event', {
    title: 'Technology Conference',
    start_date: 'December 20',
    location: 'Online',
    overview: '& <overview> '.repeat(700),
  }, { url: 'https://example.org/event', source: 'Example' });
  assert.ok(rendered.messages.length > 1);
  assert.ok(rendered.messages.every((message) => message.text.length <= 4096));
});
