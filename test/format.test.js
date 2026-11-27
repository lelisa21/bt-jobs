const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildPost } = require('../src/presentation/telegram-post');

test('formats a real technology listing with application and CV Studio links', () => {
  const job = {
    title: 'Senior Network and System Administrator',
    company: 'Global Insurance Company',
    location: 'Addis Ababa',
    job_type: 'Full time',
    qualification: 'Computer Science or Information Technology',
    experience: '4+ years',
    vacancies: null,
    deadline: 'Six consecutive days from announcement',
    overview: 'Maintain network, Microsoft, Linux, and MariaDB systems.',
    responsibilities: ['Support network infrastructure'],
    requirements: ['4+ years in Insurance'],
    extra_sections: [],
    apply: {
      method: 'in_person',
      emails: [],
      phones: ['0111263476'],
      url: null,
      instructions: 'Head Office, 5th floor',
    },
    hashtags: ['Network', 'Ethiopia'],
  };
  const detail = {
    url: 'https://ethiotechjobs.com/jobs/dd11d5ef-d77d-47a6-a151-ed7232fc56f2',
  };

  const post = buildPost(job, detail);

  assert.match(post.text, /Senior Network and System Administrator/);
  assert.match(post.text, /https:\/\/bikatech-cv-studio\.vercel\.app/);
  assert.match(post.text, /0111263476/);
  assert.equal(post.text.length < 4096, true);
});
