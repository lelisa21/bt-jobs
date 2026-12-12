const crypto = require('crypto');
const cfg = require('../config');
const store = require('../storage/seen-store');
const { listItems, fetchDetail, loadSources, sleep } = require('../sources/scraper');
const { extractJob } = require('../integrations/gemini');
const { extractJob: extractOpenRouterJob } = require('../integrations/openrouter');
const { hasConfiguredProviders } = require('../integrations/job-summary');
const { handleScrapedJob } = require('./scraped-job-handler');
const defaultAiEnhancer = require('./ai-enhancer');
const aiBudgetStore = require('../storage/ai-budget-store');
const { buildOpportunityPost } = require('../presentation/telegram-post');
const { checkChannelAdmin, checkDirectChat } = require('../integrations/telegram');
const catalog = require('../storage/job-catalog-store');
const { createJobRecord } = require('./job-record');
const { extractPublicationValue, localDateKey, parsePublicationDate } = require('../sources/publication-date');
const { isWithinPublicationWindow } = require('../sources/publication-window');
const { canonicalizeUrl, createJobDedupeKey, contentHash } = require('./dedupe');
const opportunityStore = require('../storage/opportunity-store');
const runStore = require('../storage/run-store');
const sourceStore = require('../storage/source-store');
const queueStore = require('../storage/publish-queue-store');
const settingsStore = require('../storage/settings-store');
const { classifyOpportunity } = require('../classify/classifier');
const { getExtractor } = require('../extractors');
const { startLeaseRenewal } = require('../core/lease-renewer');

const RUN_LOCK_LEASE_SECONDS = 600;

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function saveOpportunityState({ url, title, status, reason = null, rejectCode = null, data = {}, apply = {}, firstSeenAt = null, category = 'job', relevanceScore = null, sourceId = null }) {
  if (cfg.dryRun) return null;
  const canonicalUrl = canonicalizeUrl(url) || url;
  const identityTitle = title || `untitled-${sha(canonicalUrl)}`;
  const dedupeKey = createJobDedupeKey({
    title: identityTitle,
    company: data.company || data.organisation || data.provider,
    location: data.location,
    applyUrl: apply.url,
    sourceUrl: canonicalUrl,
    now: firstSeenAt ? new Date(firstSeenAt) : new Date(),
  });
  return opportunityStore.recordState({
    category,
    sourceId,
    sourceUrl: url,
    canonicalUrl,
    dedupeKey,
    contentHash: contentHash(`${identityTitle}\n${data.overview || ''}`),
    status,
    reason,
    rejectCode,
    data,
    apply,
    firstSeenAt,
    relevanceScore,
  });
}

let running = false;
let lastRun = null;
let channelVerified = false;

async function processItem(src, item, stats, preparedDetail = null, runId = null, options = {}) {
  const intakeCanonicalUrl = canonicalizeUrl(item.url) || item.url;
  const uKey = 'u:' + sha(intakeCanonicalUrl);
  const detail = preparedDetail || await fetchDetail(src, item);
  const canonicalUrl = canonicalizeUrl(detail.url) || detail.url;
  if (!preparedDetail) stats.fetched++;
  let job;
  const reject = async (code, reason, title = detail.title, category = 'job', relevanceScore = null) => {
    await store.mark(uKey, { status: 'rejected', title, sourceUrl: detail.url, rejectCode: code, reason });
    const opportunityId = await saveOpportunityState({ url: detail.url, title, status: 'rejected', reason, rejectCode: code, data: job || { title, source: src.name }, firstSeenAt: detail.firstSeenAt, category, relevanceScore, sourceId: src.id });
    stats.rejected++;
    if (runId) await runStore.event(runId, {
      level: 'info',
      code,
      message: `${title || 'Listing'} rejected: ${reason}`,
      opportunityId,
      data: { source: src.name, canonicalUrl },
    });
  };

  const keywordSettings = cfg.supabaseConfigured ? await settingsStore.get('classification_keywords', {}) : {};
  const classification = classifyOpportunity(detail.title, detail.text, keywordSettings, src.classification_threshold);
  if (!classification.accepted) {
    const reason = classification.reasons.length
      ? `Below the relevance threshold (${classification.relevance_score}): ${classification.reasons.join(', ')}`
      : 'No technology opportunity keywords matched the configured classifier.';
    await store.mark(uKey, { status: 'skip-prefilter', title: detail.title, sourceUrl: detail.url, rejectCode: 'NOT_TECH', reason });
    const opportunityId = await saveOpportunityState({ url: detail.url, title: detail.title, status: 'rejected', reason, rejectCode: 'NOT_TECH', data: { title: detail.title, source: src.name, classification }, firstSeenAt: detail.firstSeenAt, sourceId: src.id, relevanceScore: classification.relevance_score });
    stats.rejected++;
    if (runId) await runStore.event(runId, { level: 'info', code: 'NOT_TECH', message: `${detail.title || 'Listing'} rejected by technology prefilter`, opportunityId, data: { source: src.name, canonicalUrl } });
    return;
  }
  if (Array.isArray(src.categories) && src.categories.length && !src.categories.includes(classification.category)) {
    return reject('CATEGORY_NOT_ENABLED', `Classified as ${classification.category}, which is not enabled for this source.`, detail.title, classification.category, classification.relevance_score);
  }

  stats.candidatesChecked++;
  let extractionMethod = 'rules';
  const extractor = getExtractor(classification.category);
  if (!extractor) return reject('UNSUPPORTED_CATEGORY', `No extractor is configured for ${classification.category}.`, detail.title, classification.category, classification.relevance_score);
  stats.ruleCandidates++;
  job = extractor.extract(detail);

  if (job) job.category = classification.category;

  if (!job) {
    await store.mark(uKey, { status: 'rule-rejected', title: detail.title, sourceUrl: detail.url, rejectCode: 'EXTRACTION_FAILED', reason: 'The deterministic extractor could not validate this listing.' });
    const opportunityId = await saveOpportunityState({ url: detail.url, title: detail.title, status: 'rejected', reason: 'The deterministic extractor could not validate this listing.', rejectCode: 'EXTRACTION_FAILED', data: { title: detail.title, source: src.name }, firstSeenAt: detail.firstSeenAt });
    stats.rejected++;
    if (runId) await runStore.event(runId, { level: 'info', code: 'EXTRACTION_FAILED', message: `${detail.title || 'Listing'} could not be extracted`, opportunityId, data: { source: src.name, canonicalUrl } });
    log(`rule-based filter rejected: ${detail.title}`);
    return;
  }

  if (classification.category === 'job' && (!job.is_relevant || !job.title)) {
    await reject(!job.title ? 'MISSING_TITLE' : 'NOT_TECH', job.reason || (!job.title ? 'Required title was not extracted.' : 'Listing was classified as non-technology.'));
    log(`rejected: ${detail.title} (${job.reason || 'not tech'})`);
    return;
  }

  const validation = extractor.validate(job);
  if (!validation.ok) {
    const code = validation.errors[0] || 'MISSING_REQUIRED_FIELD';
    await reject(code, `Required ${classification.category} fields are missing: ${validation.errors.join(', ')}.`, job.title || detail.title, classification.category, classification.relevance_score);
    return;
  }

  const today = localDateKey(new Date(), cfg.jobTimeZone);
  const expiryDate = job.deadline_iso || job.end_date_iso;
  if (expiryDate && expiryDate < today) {
    await store.mark(uKey, { status: 'expired', title: job.title, sourceUrl: detail.url, rejectCode: 'EXPIRED', reason: `Opportunity deadline or end date ${expiryDate} has passed.` });
    const opportunityId = await saveOpportunityState({ url: detail.url, title: job.title, status: 'expired', reason: `Opportunity deadline or end date ${expiryDate} has passed.`, rejectCode: 'EXPIRED', data: job, apply: job.apply, firstSeenAt: detail.firstSeenAt, category: classification.category, sourceId: src.id, relevanceScore: classification.relevance_score });
    stats.rejected++;
    if (runId) await runStore.event(runId, { level: 'info', code: 'EXPIRED', message: `${job.title} rejected because its deadline has passed`, opportunityId, data: { deadline: job.deadline_iso, canonicalUrl } });
    return;
  }

  const published = parsePublicationDate(detail.publishedAt || extractPublicationValue(detail.text), cfg.jobTimeZone);
  const dedupeKey = `${classification.category}:${createJobDedupeKey({
    title: job.title,
    company: job.company || job.organisation || job.provider,
    location: job.location,
    applyUrl: job.apply && job.apply.url,
    sourceUrl: canonicalUrl,
    publishedAt: published && new Date(published.timestamp).toISOString(),
    now: new Date(detail.firstSeenAt || Date.now()),
  })}`;
  const cKey = 'c:' + dedupeKey;
  const ruleContentHash = contentHash(`${job.title}\n${job.overview || ''}\n${(job.requirements || []).join('\n')}`);
  const similar = classification.category === 'job' && (!cfg.dryRun || cfg.supabaseConfigured)
    ? await opportunityStore.findSimilarJob({ ...job, sourceUrl: detail.url })
    : null;
  if (similar) {
    await store.mark(uKey, { status: 'duplicate', title: job.title, sourceUrl: detail.url, rejectCode: 'DUPLICATE_OF', reason: `Similar opportunity ${similar && similar.id || 'recently published'} was found.` });
    const duplicateOpportunityId = await saveOpportunityState({ url: detail.url, title: job.title, status: 'duplicate', reason: `Similar opportunity ${similar && similar.id || 'recently published'} was found.`, rejectCode: 'DUPLICATE_OF', data: job, apply: job.apply, firstSeenAt: detail.firstSeenAt });
    stats.duplicates++;
    if (runId) await runStore.event(runId, { level: 'info', code: 'DUPLICATE_SIMILAR', message: `Similar opportunity skipped: ${job.title}`, opportunityId: duplicateOpportunityId, data: { duplicateOf: similar && similar.id, canonicalUrl, dedupeKey } });
    return;
  }

  const aiAdapter = options.aiEnhancer || defaultAiEnhancer;
  const aiEnabled = options.aiEnhancer ? options.aiEnhancer.enabled === true : cfg.geminiEnabled;
  const summaryHandler = options.scrapedJobHandler || handleScrapedJob;
  stats.aiCandidates = Number(stats.aiCandidates) || 0;
  stats.aiCalls = Number(stats.aiCalls) || 0;
  const withinAiCap = classification.category === 'job' && stats.aiCandidates < cfg.maxAiJobsPerRun;
  let aiCandidateCounted = false;
  const beforeAiRequest = async () => {
    if (stats.aiCalls >= cfg.maxAiCallsPerRun) {
      const error = new Error('Per-run AI request limit reached.');
      error.code = 'AI_RUN_LIMIT';
      throw error;
    }
    const allowed = !cfg.supabaseConfigured
      ? aiBudgetStore.claimLocalDailyCall(cfg.maxAiCallsPerDay)
      : await aiBudgetStore.claimDailyCall(cfg.maxAiCallsPerDay);
    if (!allowed) {
      const error = new Error('Daily AI request limit reached.');
      error.code = 'AI_DAILY_LIMIT';
      throw error;
    }
    stats.aiCalls++;
  };

  if (aiEnabled && withinAiCap) {
    stats.aiCandidates++;
    aiCandidateCounted = true;
    const providers = options.aiEnhancer && Array.isArray(options.aiEnhancer.providers)
      ? options.aiEnhancer.providers
      : [
        {
          name: 'gemini',
          enabled: Boolean(cfg.geminiKey && cfg.geminiModel),
          enhance: ({ beforeRequest }) => extractJob(detail, undefined, { beforeRequest, currentOpportunity: job }),
        },
        {
          name: 'openrouter',
          enabled: Boolean(cfg.openRouterEnabled && cfg.openRouterApiKey && cfg.openRouterModel),
          enhance: ({ beforeRequest }) => extractOpenRouterJob(detail, undefined, { ...cfg, currentOpportunity: job }, { beforeRequest }),
        },
      ];
    try {
      const enhanced = await aiAdapter.enhance(job, detail.text, { providers,
        enabled: true,
        beforeRequest: beforeAiRequest,
      });
      job = enhanced.opportunity;
      if (enhanced.provider) {
        extractionMethod = `${enhanced.provider}_enhanced`;
        if (enhanced.provider === 'openrouter') stats.openRouterCandidates++;
      }
    } catch (error) {
      stats.warnings.push(`AI enhancement unavailable; deterministic extraction continued (${error.message}).`);
      log(`AI enhancement unavailable; deterministic extraction continued: ${error.message}`);
    }
  }
  if (classification.category === 'job') {
    const summaryProvidersAvailable = hasConfiguredProviders(cfg);
    const summaryWithinCap = !summaryProvidersAvailable ||
      aiCandidateCounted ||
      stats.aiCandidates < cfg.maxAiJobsPerRun;
    if (summaryWithinCap) {
      if (summaryProvidersAvailable && !aiCandidateCounted) stats.aiCandidates++;
      try {
        const summarized = await summaryHandler({
          title: job.title,
          company: job.company || job.organisation || job.provider,
          overview: job.overview,
          description: detail.text || job.overview,
          responsibilities: job.responsibilities,
          requirements: job.requirements,
        }, { config: cfg, beforeRequest: beforeAiRequest });
        job = {
          ...job,
          overview: summarized.overview || job.overview,
          responsibilities: summarized.responsibilities || job.responsibilities,
          requirements: summarized.requirements || job.requirements,
          hashtags: summarized.hashtags || job.hashtags,
        };
      } catch (error) {
        stats.warnings.push(`AI summary unavailable; deterministic overview continued (${error.message}).`);
        log(`AI summary unavailable; deterministic overview continued: ${error.message}`);
      }
    }
  }
  const displaySource = detail.source || src.name;
  const post = buildOpportunityPost(classification.category, job, { ...detail, source: displaySource }, cfg.channelHandle);
  let opportunityId = null;
  let queueResult = null;
  const claimData = {
    sourceUrl: detail.url,
    canonicalUrl,
    dedupeKey,
    contentHash: ruleContentHash,
    data: { ...job, source: displaySource, ingested_from: src.name },
    apply: job.apply,
    publishedAtSource: published && new Date(published.timestamp).toISOString(),
    deadline: expiryDate,
    firstSeenAt: detail.firstSeenAt,
    extractionMethod,
    sourceId: src.id,
    category: classification.category,
    relevanceScore: classification.relevance_score,
  };
  if (!cfg.dryRun && cfg.postingEnabled) {
    let outcome;
    try {
      outcome = await opportunityStore.claimForPublish(claimData);
      if (outcome.claimed) {
        opportunityId = outcome.opportunityId;
        if (classification.category === 'job') {
          const result = await catalog.upsert(createJobRecord(job, detail));
          if (result.created) stats.catalogued++;
        }
        queueResult = await queueStore.enqueueOpportunity(opportunityId, classification.category, src.channel_id);
        if (queueResult.enqueued) {
          await opportunityStore.updateStatus(opportunityId, 'queued');
          stats.queued = (stats.queued || 0) + queueResult.enqueued;
          stats.queuedPosts = (stats.queuedPosts || 0) + 1;
        } else {
          await opportunityStore.updateStatus(opportunityId, 'discovered', { reject_reason: queueResult.reason });
          stats.warnings.push(`${job.title}: ${queueResult.reason}`);
        }
      }
    } catch (error) {
      if (opportunityId) await opportunityStore.updateStatus(opportunityId, 'discovered', { reject_reason: error.message });
      throw error;
    }
    if (!outcome.claimed) {
      await store.mark(uKey, { status: 'duplicate', title: job.title, sourceUrl: detail.url });
      const duplicateOpportunityId = await saveOpportunityState({ url: detail.url, title: job.title, status: 'duplicate', reason: 'An active or recently published opportunity has the same canonical identity.', rejectCode: 'DUPLICATE_OF', data: job, apply: job.apply, firstSeenAt: detail.firstSeenAt });
      stats.duplicates++;
      if (runId) await runStore.event(runId, { level: 'info', code: 'DUPLICATE', message: `Duplicate opportunity skipped: ${job.title}`, opportunityId: duplicateOpportunityId, data: { canonicalUrl, dedupeKey } });
      return;
    }
  } else if (!cfg.dryRun) {
    opportunityId = await saveOpportunityState({ url: detail.url, title: job.title, status: 'discovered', data: { ...job, source: displaySource, ingested_from: src.name }, apply: job.apply, firstSeenAt: detail.firstSeenAt, category: classification.category, relevanceScore: classification.relevance_score, extractionMethod, sourceId: src.id });
    if (classification.category === 'job') {
      const result = await catalog.upsert(createJobRecord(job, detail));
      if (result.created) stats.catalogued++;
    }
  }

  if (cfg.dryRun) {
    post.messages.forEach((message, index) => {
      console.log(`\n----- DRY RUN POST ${index + 1}/${post.messages.length} -----\n${message.text}\n${message.buttons ? JSON.stringify(message.buttons) : '(no button)'}\n------------------------\n`);
    });
  } else if (cfg.postingEnabled) {
    if (queueResult && queueResult.enqueued) log(`queued ${queueResult.enqueued} channel delivery(ies): ${job.title} [${src.name}]`);
  } else {
    log(`${classification.category === 'job' ? 'catalogued' : 'recorded'} without Telegram: ${job.title} [${src.name}]`);
    await store.mark(uKey, { status: 'catalogued', title: job.title });
    await store.mark(cKey, { status: 'catalogued', title: job.title });
  }
  if (runId) await runStore.event(runId, { level: 'info', code: cfg.postingEnabled ? 'OPPORTUNITY_QUEUED' : 'OPPORTUNITY_PROCESSED', message: `${cfg.postingEnabled ? 'Queued' : 'Recorded'}: ${job.title}`, opportunityId, data: { canonicalUrl, dedupeKey, category: classification.category, relevance_score: classification.relevance_score } });
  const candidate = {
    publishable: true,
    category: classification.category,
    extractionMethod,
    job,
    messages: post.messages,
  };
  if (options.onPublishCandidate) await options.onPublishCandidate(candidate);
  return candidate;
}

async function collectTodayCandidates(sources, stats, runId = null, assertLease = () => {}) {
  const candidates = [];
  const now = new Date();
  for (const src of sources) {
    assertLease();
    let items;
    try {
      items = await listItems(src);
    } catch (err) {
      stats.errors.push(`${src.name}: listing failed: ${err.message}`);
      if (runId) await runStore.event(runId, { level: 'error', code: 'SOURCE_LIST_FAILED', message: `${src.name}: ${err.message}` });
      continue;
    }
    assertLease();

    if (items.unchanged) {
      stats.unchangedSources = (stats.unchangedSources || 0) + 1;
      if (runId) await runStore.event(runId, { code: 'SOURCE_UNCHANGED', message: `${src.name}: listing page has not changed` });
      continue;
    }

    stats.listed += items.length;
    if (!items.length) {
      const message = `${src.name}: 0 listings found; check its database URL and adapter selectors`;
      stats.errors.push(message);
      if (runId) await runStore.event(runId, { level: 'warn', code: 'SOURCE_EMPTY', message });
    }

    const seenKeys = await store.hasMany(items.flatMap((item) => {
      const canonical = canonicalizeUrl(item.url) || item.url;
      return ['u:' + sha(item.url), 'u:' + sha(canonical)];
    }));
    const unseen = items
      .filter((item) => {
        const canonical = canonicalizeUrl(item.url) || item.url;
        return !seenKeys.has('u:' + sha(item.url)) && !seenKeys.has('u:' + sha(canonical));
      })
      .map((item) => ({
        item,
        published: parsePublicationDate(item.publishedAt, cfg.jobTimeZone, now),
      }));
    const fresh = [];
    let outsideWindow = 0;
    for (const candidate of unseen) {
      if (candidate.published && !isWithinPublicationWindow(candidate.published, src, now, cfg.jobTimeZone)) {
        const canonical = canonicalizeUrl(candidate.item.url) || candidate.item.url;
        await store.mark('u:' + sha(canonical), {
          status: 'not-published-today',
          title: candidate.item.title,
          sourceUrl: candidate.item.url,
          publishedAt: candidate.published.day,
          reason: 'Publication date is outside the configured collection window.',
        });
        outsideWindow++;
        stats.outsidePublicationWindow = (stats.outsidePublicationWindow || 0) + 1;
        continue;
      }
      fresh.push(candidate);
    }

    fresh
      .sort((left, right) => {
        const leftDate = left.published;
        const rightDate = right.published;
        if (leftDate && rightDate) return rightDate.timestamp - leftDate.timestamp;
        if (leftDate) return -1;
        if (rightDate) return 1;
        return 0;
      });
    fresh.length = Math.min(fresh.length, 30, Number(src.max_items_per_run || src.maxItemsPerRun || cfg.maxLinksPerSource));

    let missingPublishedDate = 0;

    for (const candidate of fresh) {
      const { item } = candidate;
      assertLease();
      try {
        const canonicalUrl = canonicalizeUrl(item.url) || item.url;
        const freshnessHours = Number(src.freshness_hours || src.freshnessHours || cfg.freshnessHours);
        const canonicalSince = new Date(Date.now() - freshnessHours * 60 * 60 * 1000).toISOString();
        if ((!cfg.dryRun || cfg.supabaseConfigured) && await opportunityStore.existsCanonical(canonicalUrl, canonicalSince)) {
          await store.mark('u:' + sha(canonicalUrl), { status: 'duplicate', title: item.title, sourceUrl: item.url });
          const duplicateOpportunityId = await saveOpportunityState({ url: item.url, title: item.title, status: 'duplicate', reason: 'Canonical source URL was already published or is queued.', rejectCode: 'DUPLICATE_OF', data: { title: item.title, source: src.name } });
          stats.duplicates++;
          if (runId) await runStore.event(runId, { level: 'info', code: 'DUPLICATE', message: `Duplicate source URL skipped: ${item.title}`, opportunityId: duplicateOpportunityId, data: { canonicalUrl, source: src.name } });
          continue;
        }
        const uKey = 'u:' + sha(canonicalUrl);
        const legacyKey = 'u:' + sha(item.url);
        const previousSeen = await store.get(uKey) || await store.get(legacyKey);
        const priorOpportunitySeen = (!cfg.dryRun || cfg.supabaseConfigured)
          ? await opportunityStore.firstSeenCanonical(canonicalUrl)
          : null;
        const firstSeenAt = previousSeen && previousSeen.metadata && previousSeen.metadata.firstSeenAt ||
          priorOpportunitySeen || new Date().toISOString();
        if (!previousSeen || previousSeen.status !== 'candidate-discovered') {
          await store.mark(uKey, { status: 'candidate-discovered', title: item.title, sourceUrl: item.url, firstSeenAt });
        }
        const detail = await fetchDetail(src, item);
        assertLease();
        stats.fetched++;
        const rawPublishedAt = detail.publishedAt || extractPublicationValue(detail.text) || item.publishedAt;
        const published = parsePublicationDate(rawPublishedAt, cfg.jobTimeZone, now) || candidate.published;
        if (!published) {
          await store.mark(uKey, {
            status: 'missing-published-date',
            title: detail.title || item.title,
            sourceUrl: detail.url,
            reason: 'The listing and its detail page did not provide a verifiable publication date.',
            firstSeenAt,
          });
          missingPublishedDate++;
          stats.missingPublishedDate = (stats.missingPublishedDate || 0) + 1;
          continue;
        }
        if (!isWithinPublicationWindow(published, src, now, cfg.jobTimeZone)) {
          await store.mark(uKey, {
            status: 'not-published-today',
            title: detail.title || item.title,
            sourceUrl: detail.url,
            publishedAt: published.day,
            reason: 'Publication date is outside the configured collection window.',
          });
          outsideWindow++;
          stats.outsidePublicationWindow = (stats.outsidePublicationWindow || 0) + 1;
          continue;
        }
        detail.publishedAt = new Date(published.timestamp).toISOString();
        detail.firstSeenAt = firstSeenAt;
        candidates.push({ src, item: { ...item, canonicalUrl }, detail, published });
      } catch (err) {
        stats.errors.push(`${src.name}: ${item.url}: ${err.message}`);
      }
      await sleep(300);
    }

    if (runId && (outsideWindow || missingPublishedDate)) {
      await runStore.event(runId, {
        level: 'info',
        code: 'PUBLICATION_WINDOW_FILTER',
        message: `${src.name}: skipped ${outsideWindow} listing(s) outside the publication window and ${missingPublishedDate} without a verifiable date`,
        data: { outsideWindow, missingPublishedDate },
      });
    }
  }
  candidates.sort((left, right) => right.published.timestamp - left.published.timestamp);
  stats.freshCandidates = candidates.length;
  return candidates;
}

async function processCandidates(candidates, stats, runId = null, processCandidate = processItem, assertLease = () => {}) {
  for (const candidate of candidates) {
    assertLease();
    if (cfg.postingEnabled && stats.queuedPosts >= cfg.maxPostsPerRun) break;
    try {
      await processCandidate(candidate.src, candidate.item, stats, candidate.detail, runId);
    } catch (err) {
      stats.errors.push(`${candidate.src.name}: ${candidate.item.url}: ${err.message}`);
      if (runId) await runStore.event(runId, { level: err.ambiguous ? 'warn' : 'error', code: err.ambiguous ? 'AMBIGUOUS_TELEGRAM_SEND' : 'CANDIDATE_FAILED', message: `${candidate.src.name}: ${err.message}`, opportunityId: err.opportunityId || null, data: { url: candidate.item.url } });
    }
    assertLease();
    await sleep(800);
    if (stats.candidatesChecked >= cfg.maxRuleCandidatesPerRun) break;
  }
}

async function runOnce(trigger = 'schedule', selectedSource = null) {
  if (running) return { skipped: true, reason: 'a run is already in progress' };
  running = true;
  classifierSettingsPromise = null;
  const stats = {
    trigger,
    started: new Date().toISOString(),
    listed: 0,
    fetched: 0,
    candidatesChecked: 0,
    aiCandidates: 0,
    aiCalls: 0,
    openRouterCandidates: 0,
    ruleCandidates: 0,
    geminiUnavailable: false,
    openRouterUnavailable: false,
    catalogued: 0,
    posted: 0,
    queued: 0,
    queuedPosts: 0,
    dmPosted: 0,
    rejected: 0,
    duplicates: 0,
    freshCandidates: 0,
    unchangedSources: 0,
    warnings: [],
    errors: [],
  };
  if (cfg.dryRun && (cfg.supabaseUrl || cfg.supabaseKey) && !cfg.supabaseConfigured) {
    const warning = 'Supabase is not configured with a project-root URL and server key; preview will skip saved deduplication state.';
    stats.warnings.push(warning);
    log(warning);
  }
  const lockOwner = `${process.pid}:${crypto.randomUUID()}`;
  const lockName = selectedSource && selectedSource.id ? `source:${selectedSource.id}` : 'job-automation';
  let lockAcquired = false;
  let runId = null;
  let leaseRenewal = null;
  try {
    if (!cfg.dryRun) {
      lockAcquired = await store.acquireAutomationLock(lockOwner, lockName, RUN_LOCK_LEASE_SECONDS);
      if (!lockAcquired) {
        stats.skipped = true;
        stats.reason = 'another automation run holds the Supabase lease';
        return stats;
      }
      leaseRenewal = startLeaseRenewal({
        renew: () => store.acquireAutomationLock(lockOwner, lockName, RUN_LOCK_LEASE_SECONDS),
        leaseSeconds: RUN_LOCK_LEASE_SECONDS,
        onLost: (error) => process.stderr.write(`[pipeline] ${lockName} lock renewal failed: ${error.message}\n`),
      });
    }
    const assertLease = () => { if (leaseRenewal) leaseRenewal.assertHeld(); };
    assertLease();

    const sources = selectedSource
      ? [sourceStore.toSource(selectedSource)]
      : (cfg.dryRun && !cfg.supabaseConfigured ? loadSources() : await sourceStore.listEnabled());
    if (!sources.length) throw new Error('No enabled sources (check sources.json / RESOURCE_URL)');
    if (!cfg.dryRun) {
      runId = await runStore.start(trigger, { sources: sources.map(({ name, url }) => ({ name, url })) }, selectedSource && selectedSource.id || null);
      await runStore.event(runId, { code: 'RUN_STARTED', message: `Automation run started: ${trigger}`, data: { sourceCount: sources.length } });
    }

    if (cfg.postingEnabled && !channelVerified) {
      const channel = await checkChannelAdmin();
      if (channel.chat.username && `@${channel.chat.username}`.toLowerCase() !== cfg.channelHandle.toLowerCase()) {
        throw new Error(`CHANNEL_HANDLE ${cfg.channelHandle} does not match the configured channel @${channel.chat.username}`);
      }
      channelVerified = true;
      log(`channel verified: ${channel.chat.title || cfg.channelId} (bot @${channel.bot.username || channel.bot.id})`);
    }

    if (cfg.postingEnabled && cfg.telegramDmEnabled) {
      const dmChat = await checkDirectChat();
      log(`private Telegram chat verified (${dmChat.type})`);
    }

    const candidates = await collectTodayCandidates(sources, stats, runId, assertLease);
    assertLease();
    await processCandidates(candidates, stats, runId, processItem, assertLease);
    assertLease();
  } catch (err) {
    stats.errors.push(err.message);
  } finally {
    if (leaseRenewal) await leaseRenewal.stop();
    if (lockAcquired) {
      try {
        await store.releaseAutomationLock(lockOwner, lockName);
      } catch (err) {
        stats.errors.push(err.message);
      }
    }
    if (runId) {
      try {
        const memory = process.memoryUsage();
        stats.memory = {
          rssMb: Math.round(memory.rss / 1024 / 1024),
          heapUsedMb: Math.round(memory.heapUsed / 1024 / 1024),
          heapTotalMb: Math.round(memory.heapTotal / 1024 / 1024),
          budgetMb: cfg.memoryBudgetMb,
        };
        await runStore.finish(runId, stats, stats.errors.length ? 'completed_with_errors' : 'completed');
      } catch (err) {
        stats.errors.push(`run history save: ${err.message}`);
      }
    }
    running = false;
    stats.finished = new Date().toISOString();
    lastRun = stats;
    log(`run done: listed=${stats.listed} fresh=${stats.freshCandidates} queued=${stats.queued} rejected=${stats.rejected} dup=${stats.duplicates} unchanged-sources=${stats.unchangedSources} errors=${stats.errors.length}`);
    stats.errors.forEach((e) => log('  error:', e));
  }
  return stats;
}

module.exports = { runOnce, collectTodayCandidates, processItem, processCandidates, getLastRun: () => lastRun, isRunning: () => running };
