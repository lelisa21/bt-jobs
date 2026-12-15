import test from 'node:test';
import assert from 'node:assert/strict';
import openrouterModule from '../src/integrations/openrouter.js';
const { extractJob } = openrouterModule;

const item = {
  source: 'Example jobs',
  url: 'https://jobs.example/detail/123',
  title: 'Software Developer',
  text: 'Requirements: two years of experience.',
  candidates: [],
};

test('extracts structured job data through OpenRouter without exposing credentials', async () => {
  const calls = [];
  const client = {
    async post(url, body, options) {
      calls.push({ url, body, options });
      return {
        data: {
          choices: [{
            message: {
              content: JSON.stringify({
                is_relevant: true,
                title: 'Software Developer',
                responsibilities: ['Maintain software systems'],
                requirements: ['Two years of experience'],
                extra_sections: [{ heading: 'Benefits', items: ['Professional development'] }],
                apply: { method: 'platform_only', url: null },
              }),
            },
          }],
        },
      };
    },
  };
  const job = await extractJob(item, client, {
    openRouterApiKey: 'test-secret',
    openRouterModel: 'openrouter/free',
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(calls[0].body.model, 'openrouter/free');
  assert.match(calls[0].body.messages[1].content, /Requirements: two years of experience/);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-secret');
  assert.deepEqual(job.responsibilities, ['Maintain software systems']);
  assert.deepEqual(job.extra_sections, [{ heading: 'Benefits', items: ['Professional development'] }]);
});

test('fails explicitly when OpenRouter has no configured key', async () => {
  let called = false;
  await assert.rejects(extractJob(item, {
    post: async () => { called = true; },
  }, {
    openRouterApiKey: '',
    openRouterModel: 'openrouter/free',
  }), /OPENROUTER_API_KEY is required/);
  assert.equal(called, false);
});
