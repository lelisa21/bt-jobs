const test = require('node:test');
const assert = require('node:assert/strict');
const cfg = require('../src/config');
const { processItem } = require('../src/jobs/pipeline');

const detail = {
  title: 'Senior Software Engineer',
  url: 'https://jobs.example/job/senior-software-engineer',
  source: 'Example Jobs',
  text: [
    'About the Job',
    'Build and maintain web applications and software systems for customers across Ethiopia.',
    'Responsibilities',
    'Design backend services and review code with the engineering team.',
    'Requirements',
    'Bachelor degree in computer science and at least three years of software development experience.',
    'How to Apply',
    'Submit your application through the company online form.',
  ].join('\n'),
  candidates: ['"Apply Here" -> https://jobs.example/job-application/senior-software-engineer'],
  firstSeenAt: new Date().toISOString(),
};
const source = { name: 'Example Jobs', url: 'https://jobs.example/jobs', categories: ['job'] };
const item = { title: detail.title, url: detail.url };

function freshStats() {
  return {
    fetched: 0, candidatesChecked: 0, aiCandidates: 0, aiCalls: 0, ruleCandidates: 0,
    rejected: 0, duplicates: 0, warnings: [], errors: [],
  };
}

test('the full item pipeline has identical publish output with AI off or when the AI adapter throws', async () => {
  const saved = {
    dryRun: cfg.dryRun,
    supabaseConfigured: cfg.supabaseConfigured,
    postingEnabled: cfg.postingEnabled,
    geminiEnabled: cfg.geminiEnabled,
    geminiKey: cfg.geminiKey,
    openRouterEnabled: cfg.openRouterEnabled,
    maxAiJobsPerRun: cfg.maxAiJobsPerRun,
  };
  const originalLog = console.log;
  cfg.dryRun = true;
  cfg.supabaseConfigured = false;
  cfg.postingEnabled = false;
  cfg.geminiEnabled = false;
  cfg.geminiKey = '';
  cfg.openRouterEnabled = false;
  cfg.maxAiJobsPerRun = 5;
  console.log = () => {};

  try {
    const outputs = [];
    const aiOff = await processItem(source, item, freshStats(), detail, null, {
      aiEnhancer: { enabled: false, enhance: async () => { throw new Error('disabled adapter must not run'); } },
      onPublishCandidate: (candidate) => outputs.push(candidate),
    });
    const aiThrows = await processItem(source, item, freshStats(), detail, null, {
      aiEnhancer: { enabled: true, enhance: async () => { throw new Error('fixture provider failure'); } },
      onPublishCandidate: (candidate) => outputs.push(candidate),
    });

    assert.equal(aiOff.publishable, true);
    assert.equal(aiThrows.publishable, true);
    assert.deepEqual(aiThrows, aiOff);
    assert.equal(outputs.length, 2);
    assert.deepEqual(outputs[1], outputs[0]);
  } finally {
    console.log = originalLog;
    Object.assign(cfg, saved);
  }
});
