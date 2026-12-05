const axios = require('axios');
const cfg = require('../config');

const SYSTEM_PROMPT = 'You are a strict data-formatting robot for a Telegram Job Channel. Take a raw, messy job description from a scraper and normalize it into a clean list of requirements. Extract the core technical stack, requirements, and responsibilities. Format them into short, punchy bullet points using simple dash signs (-) or standard professional emojis. Keep the summary body under 500 characters. DO NOT include introductory chat (e.g., \'Here is the summary\') or closing remarks. Output ONLY the clean summarized text body.';
const REQUEST_TIMEOUT_MS = 7000;
const MAX_SUMMARY_LENGTH = 499;
const MAX_DESCRIPTION_LENGTH = 12000;
const OPENROUTER_FREE_MODEL_IDS = [
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'baidu/ernie-5.5-flash-preview:free',
  'google/gemma-4-31b-it:free',
];

function isBudgetLimit(error) {
  return ['AI_RUN_LIMIT', 'AI_DAILY_LIMIT', 'AI_COOLDOWN'].includes(error && error.code);
}

function cleanProviderText(value) {
  if (typeof value !== 'string') return null;
  const text = value
    .replace(/^\s*```(?:[a-z0-9_-]+)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();
  return text && text.length <= MAX_SUMMARY_LENGTH ? text : null;
}

function extractOpenAiText(data) {
  const content = data && data.choices && data.choices[0] &&
    data.choices[0].message && data.choices[0].message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => part && part.text || '').join('');
  }
  return null;
}

function extractGeminiText(data) {
  const parts = data && data.candidates && data.candidates[0] &&
    data.candidates[0].content && data.candidates[0].content.parts;
  return Array.isArray(parts) ? parts.map((part) => part && part.text || '').join('') : null;
}

function stripHtmlAndNormalize(value) {
  return String(value || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, '\'')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 450);
}

function hasConfiguredProviders(settings = cfg) {
  return Boolean(
    (settings.geminiEnabled && settings.geminiKey && settings.geminiModel) ||
    (settings.groqEnabled && settings.groqApiKey && settings.groqModel) ||
    (settings.openRouterEnabled && settings.openRouterApiKey)
  );
}

function createInput(job = {}) {
  const title = String(job.title || '').trim();
  const company = String(job.company || '').trim();
  const description = String(job.description || '').slice(0, MAX_DESCRIPTION_LENGTH);
  return [
    `Job title: ${title || 'Not specified'}`,
    `Company: ${company || 'Not specified'}`,
    'Raw job description:',
    description,
  ].join('\n');
}

function logFailure(logger, provider, model, error) {
  const status = error && error.response && error.response.status;
  const code = error && error.code;
  const detail = status ? `HTTP ${status}` : code || 'empty or invalid response';
  logger(`[ai-summary] ${provider}${model ? ` (${model})` : ''} failed: ${detail}`);
}

async function requestSummary({ name, model, request, extract, client, beforeRequest, logger }) {
  try {
    if (beforeRequest) await beforeRequest();
    const response = await request(client);
    const summary = cleanProviderText(extract(response && response.data));
    if (summary) return summary;
    logFailure(logger, name, model, null);
  } catch (error) {
    if (isBudgetLimit(error)) throw error;
    logFailure(logger, name, model, error);
  }
  return null;
}

async function getCleanSummary(job, {
  config = cfg,
  client = axios,
  beforeRequest,
  logger = (message) => process.stderr.write(`${message}\n`),
} = {}) {
  const prompt = createInput(job);
  const providers = [];

  if (config.geminiEnabled && config.geminiKey && config.geminiModel) {
    providers.push({
      name: 'Gemini',
      model: config.geminiModel,
      request: (http) => http.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent`,
        {
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 256 },
        },
        {
          timeout: REQUEST_TIMEOUT_MS,
          headers: { 'x-goog-api-key': config.geminiKey },
        },
      ),
      extract: extractGeminiText,
    });
  }

  if (config.groqEnabled && config.groqApiKey && config.groqModel) {
    providers.push({
      name: 'Groq',
      model: config.groqModel,
      request: (http) => http.post(
        'https://api.groq.com/openai/v1/chat/completions',
        {
          model: config.groqModel,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: prompt },
          ],
          max_completion_tokens: 256,
          temperature: 0.2,
        },
        {
          timeout: REQUEST_TIMEOUT_MS,
          headers: { Authorization: `Bearer ${config.groqApiKey}` },
        },
      ),
      extract: extractOpenAiText,
    });
  }

  if (config.openRouterEnabled && config.openRouterApiKey) {
    for (const model of OPENROUTER_FREE_MODEL_IDS) {
      providers.push({
        name: 'OpenRouter',
        model,
        request: (http) => http.post(
          'https://openrouter.ai/api/v1/chat/completions',
          {
            model,
            messages: [
              { role: 'system', content: SYSTEM_PROMPT },
              { role: 'user', content: prompt },
            ],
            max_tokens: 256,
            temperature: 0.2,
          },
          {
            timeout: REQUEST_TIMEOUT_MS,
            headers: { Authorization: `Bearer ${config.openRouterApiKey}` },
          },
        ),
        extract: extractOpenAiText,
      });
    }
  }

  for (const provider of providers) {
    try {
      const summary = await requestSummary({
        ...provider,
        client,
        beforeRequest,
        logger,
      });
      if (summary) return summary;
    } catch (error) {
      if (isBudgetLimit(error)) break;
      throw error;
    }
  }

  return stripHtmlAndNormalize(job && job.description);
}

module.exports = {
  SYSTEM_PROMPT,
  REQUEST_TIMEOUT_MS,
  OPENROUTER_FREE_MODEL_IDS,
  getCleanSummary,
  hasConfiguredProviders,
  stripHtmlAndNormalize,
};
