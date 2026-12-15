import axios from 'axios';
import cfg from '../config.js';
import geminiModule from './gemini.js';
const { buildPrompt, normalize, SYSTEM } = geminiModule;

const endpoint = 'https://openrouter.ai/api/v1/chat/completions';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastCall = 0;

async function throttle() {
  const wait = lastCall + 5000 - Date.now();
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
}

function responseText(data) {
  const content = data && data.choices && data.choices[0] &&
    data.choices[0].message && data.choices[0].message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => typeof part === 'string' ? part : part && part.text || '').join('');
  }
  throw new Error('OpenRouter returned no text content');
}

function parseResponse(data) {
  const raw = responseText(data)
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim();
  return normalize(JSON.parse(raw));
}

async function extractJob(item, client = axios, settings = cfg, { beforeRequest } = {}) {
  if (!settings.openRouterApiKey) {
    throw new Error('OPENROUTER_API_KEY is required for OpenRouter extraction');
  }
  if (!settings.openRouterModel) {
    throw new Error('OPENROUTER_MODEL is required for OpenRouter extraction');
  }

  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await throttle();
      if (beforeRequest) await beforeRequest();
      const response = await client.post(endpoint, {
        model: settings.openRouterModel,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: buildPrompt(item, settings.currentOpportunity) },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.1,
      }, {
        timeout: 60000,
        headers: {
          Authorization: `Bearer ${settings.openRouterApiKey}`,
          'Content-Type': 'application/json',
          'X-Title': 'BikatTech Jobs',
        },
      });
      return parseResponse(response.data);
    } catch (error) {
      lastError = error;
      if (['AI_RUN_LIMIT', 'AI_DAILY_LIMIT'].includes(error.code)) throw error;
      const status = Number(error.response && error.response.status || error.status || 0);
      const retryable = status === 429 || status >= 500 ||
        /timeout|network|ECONN|ENOTFOUND|ETIMEDOUT/i.test(error.message || '');
      if (!retryable || attempt === 2) break;
      await sleep(2500 * attempt);
    }
  }

  if (lastError instanceof SyntaxError) {
    throw new Error('OpenRouter returned invalid JSON extraction output', { cause: lastError });
  }
  const status = Number(lastError && lastError.response && lastError.response.status || 0);
  throw new Error(`OpenRouter extraction failed${status ? ` (HTTP ${status})` : ''}: ${lastError && lastError.message}`);
}

export default { extractJob };
