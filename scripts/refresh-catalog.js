const fs = require('fs');
const path = require('path');
const cfg = require('../src/config');
const catalog = require('../src/storage/job-catalog-store');
const { fetchDetail, sleep } = require('../src/sources/scraper');
const {
  enrichJobWithListingDetails,
  extractRuleBasedJob,
} = require('../src/jobs/rule-based-extractor');
const { extractJob: extractGeminiJob } = require('../src/integrations/gemini');
const { extractJob: extractOpenRouterJob } = require('../src/integrations/openrouter');
const { createJobRecord } = require('../src/jobs/job-record');
const { isDirectApplicationUrl } = require('../src/jobs/application-link');

const catalogFile = path.resolve(cfg.catalogFile);
const dryRun = process.argv.includes('--dry-run');
const skipAi = process.argv.includes('--no-ai');

function readPublicJobs() {
  if (!fs.existsSync(catalogFile)) return [];
  const parsed = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  if (parsed.version !== 1 || !Array.isArray(parsed.jobs)) {
    throw new Error(`Unsupported public catalog format: ${catalogFile}`);
  }
  return parsed.jobs;
}

function normalizeExisting(job) {
  return {
    title: job.title,
    company: job.company,
    location: job.location,
    job_type: job.jobType,
    work_arrangement: job.workArrangement,
    qualification: job.qualification,
    experience: job.experience,
    vacancies: job.vacancies,
    salary_benefits: job.salaryBenefits,
    deadline: job.deadline,
    deadline_iso: job.deadlineIso,
    posted_at: job.publishedAt,
    overview: job.overview,
    application_location: job.applicationLocation,
    responsibilities: job.responsibilities || [],
    requirements: job.requirements || [],
    extra_sections: job.extraSections || [],
    apply: job.apply || {},
    hashtags: job.hashtags || [],
  };
}

function mergeItems(source = [], existing = []) {
  return [...new Set([...(source || []), ...(existing || [])].filter(Boolean))];
}

function mergeExtraSections(source = [], existing = []) {
  const sections = new Map();
  for (const section of [...(source || []), ...(existing || [])]) {
    if (!section || !section.heading || !Array.isArray(section.items)) continue;
    const key = section.heading.trim().toLowerCase();
    const prior = sections.get(key);
    sections.set(key, {
      heading: prior ? prior.heading : section.heading,
      items: mergeItems(section.items, prior && prior.items),
    });
  }
  return [...sections.values()];
}

function mergeJob(source, existing, detail) {
  const prior = normalizeExisting(existing);
  const merged = { ...prior, ...source };
  [
    'company', 'location', 'job_type', 'work_arrangement', 'qualification',
    'experience', 'vacancies', 'salary_benefits', 'deadline', 'deadline_iso',
    'posted_at', 'overview', 'application_location',
  ].forEach((field) => {
    merged[field] = source[field] || prior[field] || null;
  });
  merged.responsibilities = mergeItems(source.responsibilities, prior.responsibilities);
  merged.requirements = mergeItems(source.requirements, prior.requirements);
  merged.extra_sections = mergeExtraSections(source.extra_sections, prior.extra_sections);

  const oldApply = prior.apply || {};
  const newApply = source.apply || {};
  const oldApplyUrl = isDirectApplicationUrl(oldApply.url, detail.url, 'direct application')
    ? oldApply.url
    : null;
  merged.apply = {
    ...oldApply,
    ...newApply,
    method: newApply.url ? 'link' : newApply.method || oldApply.method || 'platform_only',
    emails: mergeItems(newApply.emails, oldApply.emails),
    phones: mergeItems(newApply.phones, oldApply.phones),
    url: newApply.url || oldApplyUrl,
    instructions: newApply.instructions || oldApply.instructions || null,
  };
  merged.hashtags = [...new Set([
    ...(source.hashtags || []),
    ...(prior.hashtags || []).filter((tag) => /^[A-Za-z][A-Za-z0-9]{1,28}$/.test(String(tag).replace(/^#/, ''))),
  ])].slice(0, 8);
  return merged;
}

async function extractWithProviders(detail, ruleJob) {
  if (skipAi) return ruleJob;
  let lastError = null;
  if (cfg.geminiEnabled && cfg.geminiKey) {
    try {
      return enrichJobWithListingDetails(await extractGeminiJob(detail), detail);
    } catch (error) {
      lastError = error;
      console.warn(`[refresh] Gemini unavailable for ${detail.title}; trying OpenRouter if configured.`);
    }
  }
  if (cfg.openRouterEnabled && cfg.openRouterApiKey) {
    try {
      return enrichJobWithListingDetails(await extractOpenRouterJob(detail), detail);
    } catch (error) {
      lastError = error;
      console.warn(`[refresh] OpenRouter unavailable for ${detail.title}; using source extraction.`);
    }
  }
  if (lastError) console.warn(`[refresh] AI extraction failed for ${detail.title}: ${lastError.message}`);
  return ruleJob;
}

async function refreshCatalog() {
  const staticJobs = readPublicJobs();
  const databaseJobs = dryRun ? [] : await catalog.list();
  const byId = new Map();
  for (const job of [...staticJobs, ...databaseJobs]) {
    if (job && typeof job.id === 'string') byId.set(job.id, job);
  }
  const jobs = [...byId.values()];
  if (!jobs.length) {
    console.log('No catalog entries found to refresh.');
    return;
  }

  const refreshed = [];
  for (const existing of jobs) {
    const source = (existing.sources || []).find((entry) => entry && /^https?:\/\//i.test(entry.url || ''));
    if (!source) {
      console.warn(`[refresh] No source URL for ${existing.title}; preserving existing record.`);
      refreshed.push(existing);
      continue;
    }

    try {
      const detail = await fetchDetail(
        { name: source.name || 'Source' },
        { url: source.url, title: existing.title }
      );
      const ruleJob = extractRuleBasedJob(detail);
      if (!ruleJob) {
        console.warn(`[refresh] Source did not confirm an active technology role for ${existing.title}; preserving existing record.`);
        refreshed.push(existing);
        continue;
      }

      const extracted = await extractWithProviders(detail, ruleJob);
      const merged = mergeJob(extracted, existing, detail);
      const now = new Date().toISOString();
      const record = createJobRecord(merged, detail, now);
      refreshed.push({
        ...record,
        id: existing.id,
        firstSeenAt: existing.firstSeenAt || record.firstSeenAt,
        lastSeenAt: existing.lastSeenAt || record.lastSeenAt,
      });
      console.log(`[refresh] ${existing.title}: ${merged.requirements.length} requirements, ${merged.responsibilities.length} responsibilities, ${merged.extra_sections.length} additional sections, ${merged.apply.url ? 'direct apply link found' : 'no verified direct apply link'}`);
    } catch (error) {
      console.warn(`[refresh] Could not update ${existing.title}: ${error.message}`);
      refreshed.push(existing);
    }
    await sleep(350);
  }

  if (dryRun) {
    console.log(`Preview complete. ${refreshed.length} catalog entries checked; no database or files changed.`);
    return;
  }

  cfg.validate({ needTelegram: false, needGemini: false, needAdmin: false, needDatabase: true });
  for (const record of refreshed) await catalog.upsert(record);
  console.log(`Catalog refresh complete. Updated ${refreshed.length} entries without sending Telegram messages.`);
}

refreshCatalog().catch((error) => {
  console.error(`Catalog refresh failed: ${error.message}`);
  process.exitCode = 1;
});
