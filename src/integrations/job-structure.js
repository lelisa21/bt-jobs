import axios from 'axios';
import cfg from '../config.js';
import jobSummaryModule from './job-summary.js';
const { REQUEST_TIMEOUT_MS, OPENROUTER_FREE_MODEL_IDS } = jobSummaryModule;

const SYSTEM_PROMPT = "You are a strict data-formatting robot. Extract the raw text from the job scraper and map it to three JSON keys: 'jobOverview' (a brief introductory summary paragraph), 'responsibilities' (an array of individual short core string duties), and 'requirements' (an array of specific skill/credential criteria strings). Do not include any introductory remarks, markdown wraps like ```json, or conversation. Return only the raw valid JSON payload string.";
const MAX_INPUT_LENGTH = 12000;
const MAX_OVERVIEW_LENGTH = 800;
const MAX_LIST_ITEMS = 5;
const MAX_LIST_ITEM_LENGTH = 240;

function preCleanRawText(rawDescription) {
  return String(rawDescription || '')
    .replace(/\r\n?/g, '\n')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<br\b[^>]*\/?>|<\/(?:p|div|section|article|li|h[1-6]|tr|ul|ol)\s*>/gi, '\n')
    .replace(/<(?:p|div|section|article|li|h[1-6]|tr|ul|ol)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, '\'')
    .replace(/(\d+\.)\s*/g, '\n\n$1 ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function normalizeText(value, maxLength) {
  return String(value || '')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function normalizeStructuredFields(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.jobOverview !== 'string' ||
      !Array.isArray(value.responsibilities) ||
      !Array.isArray(value.requirements) ||
      !value.responsibilities.every((item) => typeof item === 'string') ||
      !value.requirements.every((item) => typeof item === 'string')) {
    return null;
  }

  const jobOverview = normalizeText(value.jobOverview, MAX_OVERVIEW_LENGTH);
  if (!jobOverview) return null;
  const cleanList = (items) => [...new Set(items
    .map((item) => normalizeText(item, MAX_LIST_ITEM_LENGTH))
    .filter(Boolean))].slice(0, MAX_LIST_ITEMS);

  return {
    jobOverview,
    responsibilities: cleanList(value.responsibilities),
    requirements: cleanList(value.requirements),
  };
}

function parseStructuredFields(rawJson) {
  if (typeof rawJson !== 'string') return null;
  try {
    return normalizeStructuredFields(JSON.parse(rawJson));
  } catch {
    return null;
  }
}

function serializeStructuredFields(fields) {
  return JSON.stringify(fields);
}

function hasAny(text, fragments) {
  const normalized = String(text || '').toLowerCase();
  return fragments.some((fragment) => normalized.includes(fragment));
}

function localStructuredFallback(job = {}) {
  const lines = preCleanRawText(job.description)
    .split(/\n+/)
    .map((line) => normalizeText(line, MAX_LIST_ITEM_LENGTH))
    .filter(Boolean);
  const overview = [];
  const responsibilities = [];
  const requirements = [];
  const responsibilityHints = [
    'responsibilit', 'duties', 'develop', 'design', 'build', 'maintain',
    'manage', 'lead', 'support', 'implement', 'coordinate', 'test',
    'analyze', 'monitor', 'deliver', 'create', 'write', 'oversee',
  ];
  const requirementHints = [
    'requirement', 'qualification', 'degree', 'bachelor', 'master',
    'experience', 'proficiency', 'knowledge', 'skill', 'certification',
    'familiar', 'ability', 'minimum', 'years', 'must have', 'should have',
  ];
  let section = 'overview';
  let firstContent = '';

  for (const line of lines) {
    const lower = line.toLowerCase();
    const responsibilityHeading = ['key responsibilities', 'responsibilities', 'duties', 'what you will do', 'what you’ll do']
      .find((heading) => lower.startsWith(heading));
    const requirementHeading = ['requirements', 'qualifications', 'skills and experience', 'what you need', 'what we are looking for']
      .find((heading) => lower.startsWith(heading));

    if (responsibilityHeading || requirementHeading) {
      section = responsibilityHeading ? 'responsibilities' : 'requirements';
      const content = line.slice((responsibilityHeading || requirementHeading).length).replace(/^[\s:–—-]+/, '').trim();
      if (content) (section === 'responsibilities' ? responsibilities : requirements).push(content);
      continue;
    }
    if (/^(?:job )?overview\b|^about (?:the )?(?:role|job)\b/i.test(line)) {
      section = 'overview';
      const content = line.replace(/^(?:(?:job )?overview|about (?:the )?(?:role|job))\s*[:–—-]?\s*/i, '').trim();
      if (content) overview.push(content);
      continue;
    }
    if (/^(?:how to apply|application process|send your application)\b/i.test(line)) {
      section = 'ignore';
      continue;
    }

    if (section === 'ignore') continue;
    if (!firstContent) firstContent = line;
    if (section === 'overview' && !overview.length) {
      overview.push(line);
      continue;
    }
    if (section === 'responsibilities') responsibilities.push(line);
    else if (section === 'requirements') requirements.push(line);
    else if (hasAny(line, responsibilityHints)) responsibilities.push(line);
    else if (hasAny(line, requirementHints)) requirements.push(line);
    else overview.push(line);
  }

  const jobOverview = normalizeText(
    overview.join(' ') || firstContent || 'See the original listing for role details.',
    MAX_OVERVIEW_LENGTH,
  );
  const cleanList = (items) => [...new Set(items.map((item) => normalizeText(item, MAX_LIST_ITEM_LENGTH)).filter(Boolean))]
    .slice(0, MAX_LIST_ITEMS);

  return {
    jobOverview,
    responsibilities: cleanList(responsibilities),
    requirements: cleanList(requirements),
  };
}

function extractGeminiText(data) {
  const parts = data && data.candidates && data.candidates[0] &&
    data.candidates[0].content && data.candidates[0].content.parts;
  return Array.isArray(parts) ? parts.map((part) => part && part.text || '').join('') : null;
}

function extractOpenAiText(data) {
  const content = data && data.choices && data.choices[0] &&
    data.choices[0].message && data.choices[0].message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => part && part.text || '').join('');
  return null;
}

function logFailure(logger, provider, model, error) {
  const status = error && error.response && error.response.status;
  const code = error && error.code;
  const detail = status ? `HTTP ${status}` : code || 'empty or invalid JSON response';
  logger(`[ai-structure] ${provider}${model ? ` (${model})` : ''} failed: ${detail}`);
}

function isBudgetLimit(error) {
  return ['AI_RUN_LIMIT', 'AI_DAILY_LIMIT', 'AI_COOLDOWN'].includes(error && error.code);
}

async function attemptProvider({ provider, model, request, extract, client, beforeRequest, logger }) {
  try {
    if (beforeRequest) await beforeRequest();
    const response = await request(client);
    const fields = parseStructuredFields(extract(response && response.data));
    if (fields) return serializeStructuredFields(fields);
    logFailure(logger, provider, model, null);
  } catch (error) {
    if (isBudgetLimit(error)) throw error;
    logFailure(logger, provider, model, error);
  }
  return null;
}

function userPrompt(job) {
  const title = normalizeText(job.title, 300) || 'Not specified';
  const company = normalizeText(job.company, 300) || 'Not specified';
  const description = preCleanRawText(job.description).slice(0, MAX_INPUT_LENGTH);
  return `Job title: ${title}\nCompany: ${company}\nRaw job description:\n${description}`;
}

async function getAIStructuredFields(job, {
  config = cfg,
  client = axios,
  beforeRequest,
  logger = (message) => process.stderr.write(`${message}\n`),
} = {}) {
  const prompt = userPrompt(job || {});
  const providers = [];
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: prompt },
  ];

  if (config.geminiEnabled && config.geminiKey && config.geminiModel) {
    providers.push({
      provider: 'Gemini',
      model: config.geminiModel,
      extract: extractGeminiText,
      request: (http) => http.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent`,
        {
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.2, maxOutputTokens: 512 },
        },
        { timeout: REQUEST_TIMEOUT_MS, headers: { 'x-goog-api-key': config.geminiKey } },
      ),
    });
  }

  if (config.groqEnabled && config.groqApiKey && config.groqModel) {
    providers.push({
      provider: 'Groq',
      model: config.groqModel,
      extract: extractOpenAiText,
      request: (http) => http.post(
        'https://api.groq.com/openai/v1/chat/completions',
        { model: config.groqModel, messages, max_completion_tokens: 512, temperature: 0.2 },
        { timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Bearer ${config.groqApiKey}` } },
      ),
    });
  }

  if (config.openRouterEnabled && config.openRouterApiKey) {
    for (const model of OPENROUTER_FREE_MODEL_IDS) {
      providers.push({
        provider: 'OpenRouter',
        model,
        extract: extractOpenAiText,
        request: (http) => http.post(
          'https://openrouter.ai/api/v1/chat/completions',
          { model, messages, max_tokens: 512, temperature: 0.2 },
          { timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Bearer ${config.openRouterApiKey}` } },
        ),
      });
    }
  }

  for (const provider of providers) {
    try {
      const result = await attemptProvider({ ...provider, client, beforeRequest, logger });
      if (result) return result;
    } catch (error) {
      if (isBudgetLimit(error)) break;
      throw error;
    }
  }

  return serializeStructuredFields(localStructuredFallback(job));
}

export default {
  SYSTEM_PROMPT,
  preCleanRawText,
  getAIStructuredFields,
  parseStructuredFields,
  localStructuredFallback,
};
