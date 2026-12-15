import test from 'node:test';
import assert from 'node:assert/strict';
import cfg from '../src/config.js';
import pipelineModule from '../src/jobs/pipeline.js';
const { processItem } = pipelineModule;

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
    groqEnabled: cfg.groqEnabled,
    groqApiKey: cfg.groqApiKey,
    groqModel: cfg.groqModel,
    maxAiJobsPerRun: cfg.maxAiJobsPerRun,
  };
  const originalLog = console.log;
  cfg.dryRun = true;
  cfg.supabaseConfigured = false;
  cfg.postingEnabled = false;
  cfg.geminiEnabled = false;
  cfg.geminiKey = '';
  cfg.openRouterEnabled = false;
  cfg.groqEnabled = false;
  cfg.groqApiKey = '';
  cfg.groqModel = '';
  cfg.maxAiJobsPerRun = 5;
  console.log = () => {};

  try {
    const outputs = [];
    const handledJobs = [];
    const scrapedJobHandler = async (job) => {
      handledJobs.push(job);
      return {
        ...job,
        overview: 'Clean, concise job summary.',
        responsibilities: ['Design dependable APIs.'],
        requirements: ['Three years of experience.'],
        hashtags: ['NodeJS'],
      };
    };
    const aiOff = await processItem(source, item, freshStats(), detail, null, {
      aiEnhancer: { enabled: false, enhance: async () => { throw new Error('disabled adapter must not run'); } },
      scrapedJobHandler,
      onPublishCandidate: (candidate) => outputs.push(candidate),
    });
    const aiThrows = await processItem(source, item, freshStats(), detail, null, {
      aiEnhancer: { enabled: true, enhance: async () => { throw new Error('fixture provider failure'); } },
      scrapedJobHandler,
      onPublishCandidate: (candidate) => outputs.push(candidate),
    });

    assert.equal(aiOff.publishable, true);
    assert.equal(aiThrows.publishable, true);
    assert.deepEqual(aiThrows, aiOff);
    assert.equal(outputs.length, 2);
    assert.deepEqual(outputs[1], outputs[0]);
    assert.equal(handledJobs.length, 2);
    assert.match(handledJobs[0].description, /Build and maintain web applications/);
    assert.equal(handledJobs[0].title, detail.title);
    const rendered = outputs[0].messages.map((message) => message.text).join('\n');
    assert.match(rendered, /Job Overview/);
    assert.match(rendered, /Clean, concise job summary\./);
    assert.match(rendered, /Key Responsibilities/);
    assert.match(rendered, /Design dependable APIs/);
    assert.match(rendered, /Requirements/);
    assert.match(rendered, /Three years of experience/);
    assert.match(rendered, /#NodeJS/);
    const actionLabels = outputs[0].messages
      .flatMap((message) => message.buttons ? message.buttons.inline_keyboard[0].map((button) => button.text) : []);
    assert.deepEqual(actionLabels, ['View Details', 'Apply Here']);
  } finally {
    console.log = originalLog;
    Object.assign(cfg, saved);
  }
});
