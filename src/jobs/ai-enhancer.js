const settingsStore = require('../storage/settings-store');
const cfg = require('../config');

const FILLABLE_SCALARS = [
  'job_type', 'work_arrangement', 'qualification', 'experience', 'vacancies', 'salary_benefits',
];
const FILLABLE_ARRAYS = ['extra_sections', 'hashtags'];
const FAILURE_LIMIT = 3;
const COOLDOWN_MS = 30 * 60 * 1000;
let consecutiveFailures = 0;
let localCooldownUntil = 0;

function isMissing(value) {
  return value == null || value === '' || (Array.isArray(value) && value.length === 0);
}

function mergeMissingFields(ruleOpportunity, aiOpportunity) {
  if (!aiOpportunity || typeof aiOpportunity !== 'object') return { ...ruleOpportunity };
  const merged = { ...ruleOpportunity };
  for (const field of FILLABLE_SCALARS) {
    if (isMissing(merged[field]) && !isMissing(aiOpportunity[field])) merged[field] = aiOpportunity[field];
  }
  for (const field of FILLABLE_ARRAYS) {
    if (isMissing(merged[field]) && Array.isArray(aiOpportunity[field]) && aiOpportunity[field].length) {
      merged[field] = aiOpportunity[field];
    }
  }
  // Relevance, category, title and application destinations remain rule-owned.
  merged.is_relevant = ruleOpportunity.is_relevant;
  merged.reason = ruleOpportunity.reason;
  merged.title = ruleOpportunity.title;
  merged.apply = ruleOpportunity.apply;
  if (Object.hasOwn(ruleOpportunity, 'category')) merged.category = ruleOpportunity.category;
  else delete merged.category;
  return merged;
}

async function circuitOpen(now = Date.now()) {
  if (now < localCooldownUntil) return true;
  if (!cfg.supabaseConfigured || cfg.dryRun) return false;
  try {
    const persistedUntil = Date.parse(await settingsStore.get('ai_circuit_open_until'));
    if (Number.isFinite(persistedUntil) && persistedUntil > now) {
      localCooldownUntil = persistedUntil;
      return true;
    }
  } catch (error) {
    process.stderr.write(`[ai] circuit state unavailable: ${error.message}\n`);
  }
  return false;
}

async function recordFailure() {
  consecutiveFailures++;
  if (!cfg.supabaseConfigured || cfg.dryRun) {
    if (consecutiveFailures >= FAILURE_LIMIT) localCooldownUntil = Date.now() + COOLDOWN_MS;
    return;
  }
  try {
    const persisted = Number(await settingsStore.get('ai_consecutive_failures', 0)) || 0;
    const failures = persisted + 1;
    await settingsStore.set('ai_consecutive_failures', failures);
    if (failures >= FAILURE_LIMIT) {
      localCooldownUntil = Date.now() + COOLDOWN_MS;
      await settingsStore.set('ai_circuit_open_until', new Date(localCooldownUntil).toISOString());
    }
  } catch (error) {
    process.stderr.write(`[ai] circuit state save failed: ${error.message}\n`);
  }
}

async function recordSuccess() {
  consecutiveFailures = 0;
  localCooldownUntil = 0;
  if (!cfg.supabaseConfigured || cfg.dryRun) return;
  try {
    await settingsStore.set('ai_consecutive_failures', 0);
    await settingsStore.set('ai_circuit_open_until', null);
  } catch (error) {
    process.stderr.write(`[ai] circuit reset failed: ${error.message}\n`);
  }
}

async function enhance(ruleOpportunity, rawText, { providers = [], enabled, beforeRequest } = {}) {
  const base = { opportunity: { ...ruleOpportunity }, provider: null };
  if (!enabled || await circuitOpen()) return base;
  for (const provider of providers || []) {
    if (!provider || provider.enabled === false || typeof provider.enhance !== 'function') continue;
    try {
      const result = await provider.enhance({ opportunity: ruleOpportunity, rawText, beforeRequest });
      await recordSuccess();
      return {
        opportunity: mergeMissingFields(ruleOpportunity, result),
        provider: provider.name || 'ai',
      };
    } catch (error) {
      if (['AI_RUN_LIMIT', 'AI_DAILY_LIMIT', 'AI_COOLDOWN'].includes(error.code)) break;
      await recordFailure();
      process.stderr.write(`[ai] ${provider.name || 'provider'} enhancement failed: ${error.message}\n`);
      if (await circuitOpen()) break;
    }
  }
  return base;
}

function resetForTests() {
  consecutiveFailures = 0;
  localCooldownUntil = 0;
}

module.exports = { enhance, mergeMissingFields, resetForTests };
