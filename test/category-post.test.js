import test from 'node:test';
import assert from 'node:assert/strict';
import telegramPostModule from '../src/presentation/telegram-post.js';
const { buildOpportunityPost } = telegramPostModule;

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

test('normalizes source-shaped internship content and separates every BikatTech block', () => {
  const rendered = buildOpportunityPost('internship', {
    title: 'Internship',
    overview: [
      'About the role',
      '- Internship',
      'Title: IT & Network Support Intern',
      'Duration: 3 to 6 Months',
      'Stipend/Compensation: Paid',
      'Role Overview',
      'Support hardware and local networks.',
      'Key Responsibilities',
      '- Troubleshoot workstations.',
      'Requirements',
      '- Basic networking knowledge.',
    ].join('\n'),
    apply: { emails: ['apply@example.org'] },
  }, { url: 'https://example.org/internship', source: 'Example' });
  const text = rendered.messages[0].text;

  assert.match(text, /^<b>IT &amp; Network Support Intern<\/b>\n\n/);
  assert.match(text, /<b>Duration:<\/b> 3 to 6 Months\n\n<b>Stipend \/ Cost:<\/b> Paid/);
  assert.match(text, /<b>Overview<\/b>\n\nSupport hardware and local networks\./);
  assert.match(text, /<b>Key Responsibilities<\/b>\n\n- Troubleshoot workstations\./);
  assert.match(text, /<b>Requirements<\/b>\n\n- Basic networking knowledge\./);
  assert.doesNotMatch(text, /About the role|Title: IT &amp; Network Support Intern/);
});

test('splits inline source headings into formatted job sections', () => {
  const rendered = buildOpportunityPost('job', {
    title: 'Full-Stack Developer',
    overview: 'Build scalable software. Required Technical Skills Frontend Engineering - React and TypeScript. Backend Engineering - Laravel and Node.js.',
    apply: {},
  }, { url: 'https://example.org/job', source: 'Example' });
  const text = rendered.messages[0].text;

  assert.match(text, /<b>Job Overview<\/b>\n\nBuild scalable software\./);
  assert.match(text, /<b>Requirements<\/b>\n\n- Frontend Engineering: React and TypeScript\./);
  assert.match(text, /- Backend Engineering: Laravel and Node\.js\./);
  assert.doesNotMatch(text, /Required Technical Skills/);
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
