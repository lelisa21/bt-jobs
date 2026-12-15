import test from 'node:test';
import assert from 'node:assert/strict';
import jobSummaryModule from '../src/integrations/job-summary.js';
const {
  getCleanSummary,
  OPENROUTER_FREE_MODEL_IDS,
  REQUEST_TIMEOUT_MS,
  SYSTEM_PROMPT,
} = jobSummaryModule;
import scrapedJobHandlerModule from '../src/jobs/scraped-job-handler.js';
const { handleScrapedJob } = scrapedJobHandlerModule;

const configuredProviders = {
  geminiEnabled: true,
  geminiKey: 'gemini-secret',
  geminiModel: 'gemini-test',
  groqEnabled: true,
  groqApiKey: 'groq-secret',
  groqModel: 'groq-test',
  openRouterEnabled: true,
  openRouterApiKey: 'openrouter-secret',
};

test('job summaries fall through Gemini, Groq, and current OpenRouter free models in order', async () => {
  const calls = [];
  let budgetClaims = 0;
  const client = {
    async post(url, body, options) {
      calls.push({ url, body, options });
      if (url.includes('generativelanguage.googleapis.com')) {
        return { data: { candidates: [] } };
      }
      if (url.includes('api.groq.com')) throw new Error('Groq unavailable');
      if (body.model === OPENROUTER_FREE_MODEL_IDS[0]) {
        return { data: { choices: [{ message: { content: null } }] } };
      }
      return { data: { choices: [{ message: { content: '- Build reliable backend services.' } }] } };
    },
  };

  const summary = await getCleanSummary({
    title: 'Backend Engineer',
    company: 'Example',
    description: 'Build APIs and maintain production systems.',
  }, {
    config: configuredProviders,
    client,
    beforeRequest: async () => { budgetClaims++; },
    logger: () => {},
  });

  assert.equal(summary, '- Build reliable backend services.');
  assert.equal(budgetClaims, 4);
  assert.equal(calls.length, 4);
  assert.match(calls[0].url, /gemini-test:generateContent$/);
  assert.equal(calls[0].options.timeout, REQUEST_TIMEOUT_MS);
  assert.equal(calls[0].options.headers['x-goog-api-key'], 'gemini-secret');
  assert.equal(calls[0].body.systemInstruction.parts[0].text, SYSTEM_PROMPT);
  assert.equal(calls[1].url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(calls[1].body.messages[0].content, SYSTEM_PROMPT);
  assert.equal(calls[1].options.timeout, REQUEST_TIMEOUT_MS);
  assert.equal(calls[1].options.headers.Authorization, 'Bearer groq-secret');
  assert.deepEqual(calls.slice(2).map((call) => call.body.model), OPENROUTER_FREE_MODEL_IDS.slice(0, 2));
  assert.equal(calls[2].body.messages[0].content, SYSTEM_PROMPT);
  assert.equal(calls[2].options.timeout, REQUEST_TIMEOUT_MS);
  assert.equal(calls[2].options.headers.Authorization, 'Bearer openrouter-secret');
});

test('oversized provider output is rejected before trying the next tier', async () => {
  const calls = [];
  const summary = await getCleanSummary({
    title: 'Developer',
    description: 'A role description.',
  }, {
    config: { ...configuredProviders, groqEnabled: false, openRouterEnabled: false },
    client: {
      async post(url) {
        calls.push(url);
        return { data: { candidates: [{ content: { parts: [{ text: 'x'.repeat(500) }] } }] } };
      },
    },
    logger: () => {},
  });

  assert.equal(calls.length, 1);
  assert.equal(summary, 'A role description.');
});

test('local fallback removes HTML, normalizes whitespace, and truncates to 450 characters', async () => {
  const summary = await getCleanSummary({
    description: `<style>hidden</style><p>  ${'Useful requirements '.repeat(60)}&amp; responsibilities</p>`,
  }, {
    config: { geminiEnabled: false, groqEnabled: false, openRouterEnabled: false },
  });

  assert.equal(summary.length, 450);
  assert.doesNotMatch(summary, /<[^>]*>/);
  assert.doesNotMatch(summary, /\s{2,}/);
  assert.match(summary, /Useful requirements/);
});

test('scraped-job handler uses the cleaned summary as the rendered overview', async () => {
  const result = await handleScrapedJob({
    title: 'Software Engineer',
    company: 'Example Ltd',
    description: '<p>  Maintain software systems.  </p>',
    requirements: ['Three years of experience'],
  }, {
    config: { geminiEnabled: false, groqEnabled: false, openRouterEnabled: false },
  });

  assert.equal(result.overview, 'Maintain software systems.');
  assert.deepEqual(result.requirements, ['Three years of experience']);
});
