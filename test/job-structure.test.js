import test from 'node:test';
import assert from 'node:assert/strict';
import jobStructureModule from '../src/integrations/job-structure.js';
const {
  getAIStructuredFields,
  localStructuredFallback,
  preCleanRawText,
  SYSTEM_PROMPT,
} = jobStructureModule;
import scrapedJobHandlerModule from '../src/jobs/scraped-job-handler.js';
const { handleScrapedJob } = scrapedJobHandlerModule;
import jobSummaryModule from '../src/integrations/job-summary.js';
const { OPENROUTER_FREE_MODEL_IDS, REQUEST_TIMEOUT_MS } = jobSummaryModule;

const enabledConfig = {
  geminiEnabled: true,
  geminiKey: 'gemini-key',
  geminiModel: 'gemini-current',
  groqEnabled: true,
  groqApiKey: 'groq-key',
  groqModel: 'groq-current',
  openRouterEnabled: true,
  openRouterApiKey: 'openrouter-key',
};

const validFields = {
  jobOverview: 'Build software products for customers.',
  responsibilities: ['Design APIs', 'Review code'],
  requirements: ['Computer science degree', 'Three years of experience'],
};

test('preCleanRawText separates jammed numeric blocks and normalizes tags, entities, and vertical gaps', () => {
  const cleaned = preCleanRawText('<div>1.Title&nbsp;&amp; 2.Detail</div>\n\n\n');
  assert.equal(cleaned, '1. Title &\n\n2. Detail');
  assert.equal(preCleanRawText('<p>Overview</p><p>Details</p>'), 'Overview\n\nDetails');
});

test('structured fields fall through Gemini, Groq, then available OpenRouter free models', async () => {
  const calls = [];
  const client = {
    async post(url, body, options) {
      calls.push({ url, body, options });
      if (url.includes('generativelanguage.googleapis.com')) return { data: { candidates: [] } };
      if (url.includes('api.groq.com')) {
        return { data: { choices: [{ message: { content: 'not JSON' } }] } };
      }
      if (body.model === OPENROUTER_FREE_MODEL_IDS[0]) {
        return { data: { choices: [{ message: { content: '```json\n{}\n```' } }] } };
      }
      return { data: { choices: [{ message: { content: JSON.stringify(validFields) } }] } };
    },
  };

  const result = await getAIStructuredFields({
    title: 'Node.js Engineer',
    company: 'Example',
    description: '<p>Build APIs&nbsp;and maintain services.</p>',
  }, { config: enabledConfig, client, logger: () => {} });

  assert.deepEqual(JSON.parse(result), validFields);
  assert.equal(calls.length, 4);
  assert.match(calls[0].url, /gemini-current:generateContent$/);
  assert.equal(calls[0].body.systemInstruction.parts[0].text, SYSTEM_PROMPT);
  assert.equal(calls[0].body.generationConfig.responseMimeType, 'application/json');
  assert.equal(calls[0].options.timeout, REQUEST_TIMEOUT_MS);
  assert.equal(calls[1].body.messages[0].content, SYSTEM_PROMPT);
  assert.equal(calls[1].options.timeout, REQUEST_TIMEOUT_MS);
  assert.deepEqual(calls.slice(2).map((call) => call.body.model), OPENROUTER_FREE_MODEL_IDS.slice(0, 2));
  assert.equal(calls[2].body.messages[0].content, SYSTEM_PROMPT);
  assert.equal(calls[2].options.timeout, REQUEST_TIMEOUT_MS);
});

test('all provider failures produce a valid local structured JSON fallback', async () => {
  const calls = [];
  const result = await getAIStructuredFields({
    title: 'Developer',
    description: 'Build accessible web applications.\nRequirements:\nThree years of experience.',
  }, {
    config: enabledConfig,
    client: {
      async post() {
        calls.push(true);
        throw new Error('provider unavailable');
      },
    },
    logger: () => {},
  });

  assert.equal(calls.length, 2 + OPENROUTER_FREE_MODEL_IDS.length);
  assert.deepEqual(JSON.parse(result), {
    jobOverview: 'Build accessible web applications.',
    responsibilities: [],
    requirements: ['Three years of experience.'],
  });
});

test('local structured fallback separates overview, duties, and requirements from source headings', () => {
  const fields = localStructuredFallback({
    description: [
      'About the Job',
      'Build web applications for local customers.',
      'Key Responsibilities',
      '- Design backend APIs',
      '- Review code with the team',
      'Requirements',
      '- Bachelor degree in computer science',
      '- Three years of experience',
      'How to Apply',
      'Send your CV to jobs@example.com',
    ].join('\n'),
  });

  assert.equal(fields.jobOverview, 'Build web applications for local customers.');
  assert.deepEqual(fields.responsibilities, ['Design backend APIs', 'Review code with the team']);
  assert.deepEqual(fields.requirements, ['Bachelor degree in computer science', 'Three years of experience']);
});

test('handleScrapedJob cleans input, parses structured JSON, and derives title hashtags', async () => {
  let received;
  const result = await handleScrapedJob({
    title: 'Mobile Node.js Developer',
    company: 'Example Ltd',
    description: '<p>1.Build mobile apps&nbsp;&amp; services</p>',
    requirements: ['Existing requirement'],
  }, {
    getAIStructuredFields: async (job) => {
      received = job;
      return JSON.stringify(validFields);
    },
  });

  assert.equal(received.description, '1. Build mobile apps & services');
  assert.equal(result.overview, validFields.jobOverview);
  assert.deepEqual(result.responsibilities, validFields.responsibilities);
  assert.deepEqual(result.requirements, validFields.requirements);
  assert.deepEqual(result.hashtags, ['MobileDevelopment', 'NodeJS']);
});
