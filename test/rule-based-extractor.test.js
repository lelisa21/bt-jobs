import test from 'node:test';
import assert from 'node:assert/strict';
import ruleBasedExtractorModule from '../src/jobs/rule-based-extractor.js';
const { extractRuleBasedJob } = ruleBasedExtractorModule;

test('preserves long source sections and chooses an application URL over a career guide', () => {
  const overview = `Role overview ${'source details '.repeat(60)} OVERVIEW-END`;
  const requirement = `Requirement ${'exact source qualification '.repeat(30)} REQUIREMENT-END`;
  const responsibility = `Responsibility ${'exact source duty '.repeat(30)} RESPONSIBILITY-END`;
  const detail = {
    title: 'Senior Software Engineer',
    url: 'https://jobs.example/job/senior-software-engineer',
    text: [
      'About the Job',
      overview,
      'Responsibilities',
      responsibility,
      'Benefits',
      'Health insurance and annual professional development allowance',
      'Experience',
      'At least 4 years of professional experience',
      'Requirements',
      requirement,
      'How to Apply',
      'Submit your application through the online form.',
    ].join('\n'),
    candidates: [
      '"Career Guide" -> https://jobs.example/career-guide',
      '"Apply Here" -> https://jobs.example/job-application/senior-software-engineer',
      '"Job Details" -> https://jobs.example/job/senior-software-engineer',
    ],
  };

  const job = extractRuleBasedJob(detail);

  assert.ok(job);
  assert.match(job.overview, /OVERVIEW-END/);
  assert.match(job.responsibilities.join('\n'), /RESPONSIBILITY-END/);
  assert.match(job.requirements.join('\n'), /REQUIREMENT-END/);
  assert.equal(job.experience, 'At least 4 years of professional experience');
  assert.ok(job.extra_sections.some((section) => section.heading === 'Salary & Benefits' &&
    section.items.includes('Health insurance and annual professional development allowance')));
  assert.equal(job.apply.url, 'https://jobs.example/job-application/senior-software-engineer');
  assert.match(job.apply.instructions, /online form/);
});

test('stops metadata extraction before neighboring deadline and listing sections', () => {
  const job = extractRuleBasedJob({
    title: 'IT Project Manager',
    url: 'https://jobs.example/job/project-manager',
    text: [
      'Experience',
      '2-5 years',
      'Deadline',
      'Dec. 2, 2026 (4 days left)',
      'Job Summary',
      'Manage technology projects and coordinate technical teams.',
      'Education',
      'Bachelor degree in Computer Science.',
    ].join('\n'),
  });

  assert.ok(job);
  assert.equal(job.experience, '2-5 years');
  assert.equal(job.deadline, 'December 2, 2026');
  assert.equal(job.overview, 'Manage technology projects and coordinate technical teams.');
  assert.equal(job.qualification, 'Bachelor degree in Computer Science.');
});

test('recognizes data center infrastructure roles without admitting non-tech engineers', () => {
  const details = {
    url: 'https://jobs.example/job/data-center-engineer',
    text: 'Operate and maintain data center infrastructure, monitor server systems, and support network reliability.',
  };

  assert.ok(extractRuleBasedJob({ ...details, title: 'Data center Engineer' }));
  assert.ok(extractRuleBasedJob({ ...details, title: 'Data centre Engineer' }));
  assert.equal(extractRuleBasedJob({ ...details, title: 'Electrical Engineer' }), null);
});

test('recognizes common platform and API roles while keeping ambiguous roles excluded', () => {
  const details = {
    url: 'https://jobs.example/job/technology-role',
    text: 'Design, build, and maintain software systems, integrations, and data services for the organization.',
  };
  const technicalTitles = [
    'ERPNext Developer & Implementation Specialist',
    'Full-Stack Software, Web & App Developer',
    'Senior API Engineer',
    'Senior IT Officer',
  ];

  technicalTitles.forEach((title) => {
    assert.ok(extractRuleBasedJob({ ...details, title }), `${title} should be recognized`);
  });
  assert.equal(extractRuleBasedJob({ ...details, title: 'Senior Business Analyst' }), null);
  assert.equal(extractRuleBasedJob({ ...details, title: 'IT And Marketing Director' }), null);
});
