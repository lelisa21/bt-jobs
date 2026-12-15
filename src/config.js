import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import path from 'path';

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const positiveInteger = (v, d) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : d; };
const bool = (v) => String(v).toLowerCase() === 'true';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dryRun = bool(process.env.DRY_RUN);
const postingEnabled = !dryRun && bool(process.env.POSTING_ENABLED);
const geminiEnabled = bool(process.env.GEMINI_ENABLED);
const openRouterApiKey = String(process.env.OPENROUTER_API_KEY || '').trim();
const openRouterEnabled = process.env.OPENROUTER_ENABLED === undefined
  ? false
  : bool(process.env.OPENROUTER_ENABLED);
const groqApiKey = String(process.env.GROQ_API_KEY || '').trim();
const configuredChannelId = String(process.env.TELEGRAM_CHANNEL_ID || '').trim();
const channelHandle = String(process.env.CHANNEL_HANDLE || '@BikatTech').trim();
const telegramChannelId = /^-100\d+$/.test(configuredChannelId) ? configuredChannelId : channelHandle;
const telegramDmChatId = String(process.env.TELEGRAM_DM_CHAT_ID || '').trim();
const supabaseUrl = String(process.env.SUPABASE_URL || '').trim();
const supabaseKey = String(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
let supabaseUrlIsValid = false;
try {
  const parsedSupabaseUrl = new URL(supabaseUrl);
  supabaseUrlIsValid = parsedSupabaseUrl.protocol === 'https:' &&
    parsedSupabaseUrl.pathname === '/' &&
    !parsedSupabaseUrl.search &&
    !parsedSupabaseUrl.hash;
} catch {
  supabaseUrlIsValid = false;
}
const schedulerMode = 'database';

const cfg = {
  geminiKey: process.env.GEMINI_API_KEY,
  geminiModel: String(process.env.GEMINI_MODEL || '').trim(),
  geminiEnabled,
  openRouterApiKey,
  openRouterModel: String(process.env.OPENROUTER_MODEL || '').trim(),
  openRouterEnabled,
  groqApiKey,
  groqModel: String(process.env.GROQ_MODEL || '').trim(),
  groqEnabled: bool(process.env.GROQ_ENABLED),
  botToken: process.env.TELEGRAM_BOT_TOKEN,
  channelId: telegramChannelId,
  channelHandle,
  telegramDmEnabled: bool(process.env.TELEGRAM_DM_ENABLED),
  telegramDmChatId,
  supabaseUrl,
  supabaseKey,
  supabaseConfigured: Boolean(supabaseUrlIsValid && supabaseKey),
  schedulerMode,
  tickToken: String(process.env.TICK_TOKEN || '').trim(),
  maxSourcesPerTick: num(process.env.MAX_SOURCES_PER_TICK, 3),
  resourceUrls: (process.env.RESOURCE_URL || '').split(',').map((s) => s.trim()).filter(Boolean),
  adminUser: process.env.ADMIN_USER || 'admin',
  adminEmail: String(process.env.ADMIN_EMAIL || process.env.ADMIN_USER || 'admin').trim().toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD,
  port: num(process.env.PORT, 3000),
  host: process.env.HOST || '0.0.0.0',
  sourcesFile: path.resolve(root, process.env.SOURCES_FILE || './sources.json'),
  maxPostsPerRun: positiveInteger(process.env.MAX_POSTS_PER_RUN, 5),
  maxLinksPerSource: num(process.env.MAX_LINKS_PER_SOURCE, 25),
  maxAiJobsPerRun: num(process.env.MAX_AI_JOBS_PER_RUN, 5),
  maxAiCallsPerRun: num(process.env.MAX_AI_CALLS_PER_RUN, 10),
  maxAiCallsPerDay: num(process.env.MAX_AI_CALLS_PER_DAY, 50),
  maxRuleCandidatesPerRun: num(process.env.MAX_RULE_CANDIDATES_PER_RUN, 50),
  freshnessHours: num(process.env.FRESHNESS_HOURS, 72),
  memoryBudgetMb: num(process.env.MEMORY_BUDGET_MB, 512),
  sessionSecret: String(process.env.SESSION_SECRET || '').trim(),
  jobTimeZone: process.env.JOB_TIME_ZONE || 'Africa/Addis_Ababa',
  dryRun,
  postingEnabled,
};

function validate({
  needTelegram = true,
  needGemini = true,
  needAdmin = true,
  needDm = false,
  needDatabase = false,
  needTickToken = false,
} = {}) {
  const missing = [];
  if (needGemini && !cfg.geminiKey) missing.push('GEMINI_API_KEY');
  if (needTelegram && !cfg.botToken) missing.push('TELEGRAM_BOT_TOKEN');
  if (needTelegram && !cfg.channelId) missing.push('TELEGRAM_CHANNEL_ID');
  if (needDm && !cfg.telegramDmChatId) missing.push('TELEGRAM_DM_CHAT_ID');
  if (needDatabase && !cfg.supabaseUrl) missing.push('SUPABASE_URL');
  else if (needDatabase && !supabaseUrlIsValid) {
    throw new Error('SUPABASE_URL must be the HTTPS Supabase project root URL without a REST path; use SUPABASE_DB_URL for PostgreSQL connections');
  }
  if (needDatabase && !cfg.supabaseKey) missing.push('SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY');
  if (needTickToken && !cfg.tickToken) missing.push('TICK_TOKEN');
  if (needAdmin && !cfg.adminPassword) missing.push('ADMIN_PASSWORD');
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
  if (needDm && !/^\d+$/.test(cfg.telegramDmChatId)) {
    throw new Error('TELEGRAM_DM_CHAT_ID must be the numeric ID of a private Telegram chat');
  }
}

cfg.validate = validate;
export default cfg;
