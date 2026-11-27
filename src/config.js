require('dotenv').config();
const path = require('path');

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const bool = (v) => String(v).toLowerCase() === 'true';
const root = path.join(__dirname, '..');
const dryRun = bool(process.env.DRY_RUN);
const postingEnabled = !dryRun && bool(process.env.POSTING_ENABLED);
const configuredChannelId = String(process.env.TELEGRAM_CHANNEL_ID || '').trim();
const channelHandle = String(process.env.CHANNEL_HANDLE || '@BikatTech').trim();
const telegramChannelId = /^-100\d+$/.test(configuredChannelId) ? configuredChannelId : channelHandle;

const cfg = {
  geminiKey: process.env.GEMINI_API_KEY,
  geminiModel: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
  botToken: process.env.TELEGRAM_BOT_TOKEN,
  channelId: telegramChannelId,
  channelHandle,
  cvStudioUrl: process.env.CV_STUDIO_URL || 'https://bikatech-cv-studio.vercel.app',
  resourceUrls: (process.env.RESOURCE_URL || '').split(',').map((s) => s.trim()).filter(Boolean),
  intervalHours: num(process.env.POSTING_INTERVAL_HOURS, 3),
  adminUser: process.env.ADMIN_USER || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD,
  port: num(process.env.PORT, 3000),
  host: process.env.HOST || '127.0.0.1',
  dataDir: path.resolve(root, process.env.DATA_DIR || './data'),
  catalogFile: path.resolve(root, process.env.JOB_CATALOG_FILE || './public/data/jobs.json'),
  sourcesFile: path.resolve(root, process.env.SOURCES_FILE || './sources.json'),
  maxPostsPerRun: num(process.env.MAX_POSTS_PER_RUN, 5),
  maxLinksPerSource: num(process.env.MAX_LINKS_PER_SOURCE, 25),
  maxAiJobsPerRun: num(process.env.MAX_AI_JOBS_PER_RUN, 5),
  seedFirstRun: bool(process.env.SEED_ON_FIRST_RUN),
  dryRun,
  postingEnabled,
};

function validate({ needTelegram = true, needGemini = true, needAdmin = true } = {}) {
  const missing = [];
  if (needGemini && !cfg.geminiKey) missing.push('GEMINI_API_KEY');
  if (needTelegram && !cfg.botToken) missing.push('TELEGRAM_BOT_TOKEN');
  if (needTelegram && !cfg.channelId) missing.push('TELEGRAM_CHANNEL_ID');
  if (needAdmin && !cfg.adminPassword) missing.push('ADMIN_PASSWORD');
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
}

module.exports = cfg;
module.exports.validate = validate;
