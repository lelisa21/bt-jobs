const crypto = require('crypto');
const cfg = require('../config');
const store = require('../storage/seen-store');
const { listItems, fetchDetail, loadSources, sleep } = require('../sources/scraper');
const { extractJob } = require('../integrations/gemini');
const { extractJob: extractOpenRouterJob } = require('../integrations/openrouter');
const { extractRuleBasedJob, enrichJobWithListingDetails } = require('./rule-based-extractor');
const { buildPost } = require('../presentation/telegram-post');
const { sendPost, checkChannelAdmin, checkDirectChat } = require('../integrations/telegram');
const catalog = require('../storage/job-catalog-store');
const publishLog = require('../storage/publish-log-store');
const { createJobRecord } = require('./job-record');
const { deliverPost, retryPendingChannelPosts, retryPendingDirectMessages } = require('./post-delivery');
const { extractPublicationValue, localDateKey, parsePublicationDate } = require('../sources/publication-date');
const { canonicalizeUrl, createJobDedupeKey, contentHash, isFresh } = require('./dedupe');
const opportunityStore = require('../storage/opportunity-store');
const runStore = require('../storage/run-store');
const { claimAndPublish } = require('./claim-publish');
const sourceStore = require('../storage/source-store');

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function saveOpportunityState({ url, title, status, reason = null, rejectCode = null, data = {}, apply = {}, firstSeenAt = null }) {
  if (cfg.dryRun) return null;
  const canonicalUrl = canonicalizeUrl(url) || url;
  const identityTitle = title || `untitled-${sha(canonicalUrl)}`;
  const dedupeKey = createJobDedupeKey({
    title: identityTitle,
    company: data.company,
    location: data.location,
    applyUrl: apply.url,
    sourceUrl: canonicalUrl,
    now: firstSeenAt ? new Date(firstSeenAt) : new Date(),
  });
  return opportunityStore.recordState({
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
  });
}

// Cheap pre-filter so we don't spend Gemini quota on obviously unrelated listings.
// Deliberately loose: Gemini makes the final relevance decision.
const TECH = new RegExp(
  [
    'software', 'developer', 'programmer', 'full[- ]?stack', 'front[- ]?end', 'back[- ]?end', 'mobile app',
    'android', '\\bios\\b', 'flutter', 'react', 'node\\.?js', 'python', 'java\\b', 'php', 'laravel', '\\.net',
    'web ', 'devops', 'cloud', 'aws', 'azure', 'data (scien|analy|engineer)', 'machine learning', '\\bai\\b',
    'artificial intelligence', 'database', '\\bdba\\b', 'sql', 'cyber', 'security (analyst|engineer|officer|specialist)',
    'ethical hack', 'penetration', 'network', 'system(s)? (admin|engineer|analyst)', 'hardware',
    '\\bqa\\b', 'quality assurance', 'tester', 'testing', '\\bux\\b', '\\bui\\b', 'product (designer|manager)',
    'it support', 'help ?desk', 'business intelligence', '\\bbi\\b', 'it project', 'ict', 'information technology',
    'technical support', 'sysadmin', 'engineer',
  ].join('|'),
  'i'
);

let running = false;
let lastRun = null;
let channelVerified = false;

async function processItem(src, item, stats, preparedDetail = null, runId = null) {
  const canonicalUrl = canonicalizeUrl(item.url) || item.url;
  const uKey = 'u:' + sha(canonicalUrl);
  const detail = preparedDetail || await fetchDetail(src, item);
  if (!preparedDetail) stats.fetched++;
  const reject = async (code, reason, title = detail.title) => {
    await store.mark(uKey, { status: 'rejected', title, sourceUrl: detail.url, rejectCode: code, reason });
    const opportunityId = await saveOpportunityState({ url: detail.url, title, status: 'rejected', reason, rejectCode: code, data: job || { title }, firstSeenAt: detail.firstSeenAt });
    stats.rejected++;
    if (runId) await runStore.event(runId, {
      level: 'info',
      code,
      message: `${title || 'Listing'} rejected: ${reason}`,
      opportunityId,
      data: { source: src.name, canonicalUrl },
    });
  };

  if (!TECH.test(`${detail.title}\n${detail.text}`)) {
    const reason = 'No technology-role signal found in the title or listing text.';
    await store.mark(uKey, { status: 'skip-prefilter', title: detail.title, sourceUrl: detail.url, rejectCode: 'NOT_TECH', reason });
    const opportunityId = await saveOpportunityState({ url: detail.url, title: detail.title, status: 'rejected', reason, rejectCode: 'NOT_TECH', data: { title: detail.title, source: src.name }, firstSeenAt: detail.firstSeenAt });
    stats.rejected++;
    if (runId) await runStore.event(runId, { level: 'info', code: 'NOT_TECH', message: `${detail.title || 'Listing'} rejected by technology prefilter`, opportunityId, data: { source: src.name, canonicalUrl } });
    return;
  }

  stats.candidatesChecked++;
  let job;
  let extractionMethod = 'rules';
  const withinAiCap = stats.aiCandidates < cfg.maxAiJobsPerRun;
  const useGemini = withinAiCap && cfg.geminiEnabled && Boolean(cfg.geminiKey) && !stats.geminiUnavailable;
  const useOpenRouter = withinAiCap && cfg.openRouterEnabled && Boolean(cfg.openRouterApiKey) && !stats.openRouterUnavailable;
  if (useGemini) {
    stats.aiCandidates++;
    try {
      job = enrichJobWithListingDetails(await extractJob(detail), detail);
      if (job) extractionMethod = 'gemini';
    } catch (err) {
      stats.geminiUnavailable = true;
      const warning = `Gemini unavailable (${err.message}); ${useOpenRouter ? 'trying OpenRouter fallback.' : 'using rule-based extraction.'}`;
      stats.warnings.push(warning);
      log(warning);
    }
  }
  if (!job && useOpenRouter && stats.aiCandidates < cfg.maxAiJobsPerRun) {
    stats.aiCandidates++;
    stats.openRouterCandidates++;
    try {
      job = enrichJobWithListingDetails(await extractOpenRouterJob(detail), detail);
      if (job) extractionMethod = 'openrouter';
    } catch (err) {
      stats.openRouterUnavailable = true;
      const warning = `OpenRouter unavailable (${err.message}); using rule-based extraction for the rest of this run.`;
      stats.warnings.push(warning);
      log(warning);
    }
  }
  if (!job) {
    stats.ruleCandidates++;
    job = extractRuleBasedJob(detail);
  }

  if (!job) {
    await store.mark(uKey, { status: 'rule-rejected', title: detail.title, sourceUrl: detail.url, rejectCode: 'EXTRACTION_FAILED', reason: 'The deterministic extractor could not validate this listing.' });
    const opportunityId = await saveOpportunityState({ url: detail.url, title: detail.title, status: 'rejected', reason: 'The deterministic extractor could not validate this listing.', rejectCode: 'EXTRACTION_FAILED', data: { title: detail.title, source: src.name }, firstSeenAt: detail.firstSeenAt });
    stats.rejected++;
    if (runId) await runStore.event(runId, { level: 'info', code: 'EXTRACTION_FAILED', message: `${detail.title || 'Listing'} could not be extracted`, opportunityId, data: { source: src.name, canonicalUrl } });
    log(`rule-based filter rejected: ${detail.title}`);
    return;
  }

  if (!job.is_relevant || !job.title) {
    await reject(!job.title ? 'MISSING_TITLE' : 'NOT_TECH', job.reason || (!job.title ? 'Required title was not extracted.' : 'Listing was classified as non-technology.'));
    log(`rejected: ${detail.title} (${job.reason || 'not tech'})`);
    return;
  }

  const today = localDateKey(new Date(), cfg.jobTimeZone);
  if (job.deadline_iso && job.deadline_iso < today) {
    await store.mark(uKey, { status: 'expired', title: job.title, sourceUrl: detail.url, rejectCode: 'EXPIRED', reason: `Application deadline ${job.deadline_iso} has passed.` });
    const opportunityId = await saveOpportunityState({ url: detail.url, title: job.title, status: 'expired', reason: `Application deadline ${job.deadline_iso} has passed.`, rejectCode: 'EXPIRED', data: job, apply: job.apply, firstSeenAt: detail.firstSeenAt });
    stats.rejected++;
    if (runId) await runStore.event(runId, { level: 'info', code: 'EXPIRED', message: `${job.title} rejected because its deadline has passed`, opportunityId, data: { deadline: job.deadline_iso, canonicalUrl } });
    return;
  }

  const published = parsePublicationDate(detail.publishedAt || extractPublicationValue(detail.text), cfg.jobTimeZone);
  const dedupeKey = createJobDedupeKey({
    title: job.title,
    company: job.company,
    location: job.location,
    applyUrl: job.apply && job.apply.url,
    sourceUrl: canonicalUrl,
    publishedAt: published && new Date(published.timestamp).toISOString(),
    now: new Date(detail.firstSeenAt || Date.now()),
  });
  const cKey = 'c:' + dedupeKey;
  const post = buildPost(job, detail, cfg.channelHandle);
  const similar = (!cfg.dryRun || cfg.supabaseConfigured)
    ? await opportunityStore.findSimilarJob({ ...job, sourceUrl: detail.url })
    : null;
  if (similar) {
    await store.mark(uKey, { status: 'duplicate', title: job.title, sourceUrl: detail.url, rejectCode: 'DUPLICATE_OF', reason: `Similar opportunity ${similar && similar.id || 'recently published'} was found.` });
    const duplicateOpportunityId = await saveOpportunityState({ url: detail.url, title: job.title, status: 'duplicate', reason: `Similar opportunity ${similar && similar.id || 'recently published'} was found.`, rejectCode: 'DUPLICATE_OF', data: job, apply: job.apply, firstSeenAt: detail.firstSeenAt });
    stats.duplicates++;
    if (runId) await runStore.event(runId, { level: 'info', code: 'DUPLICATE_SIMILAR', message: `Similar opportunity skipped: ${job.title}`, opportunityId: duplicateOpportunityId, data: { duplicateOf: similar && similar.id, canonicalUrl, dedupeKey } });
    return;
  }
  let delivery = null;
  let opportunityId = null;
  const claimData = {
    sourceUrl: detail.url,
    canonicalUrl,
    dedupeKey,
    contentHash: contentHash(`${job.title}\n${job.overview || ''}\n${(job.requirements || []).join('\n')}`),
    data: job,
    apply: job.apply,
    publishedAtSource: published && new Date(published.timestamp).toISOString(),
    deadline: job.deadline_iso,
    firstSeenAt: detail.firstSeenAt,
    extractionMethod,
  };
  if (!cfg.dryRun && cfg.postingEnabled) {
    let outcome;
    try {
      outcome = await claimAndPublish({
        claim: () => opportunityStore.claimForPublish(claimData),
        prepare: async () => {
          const result = await catalog.upsert(createJobRecord(job, detail));
          if (result.created) stats.catalogued++;
        },
        publish: () => deliverPost({
          store,
          sendPost,
          sourceKey: uKey,
          canonicalKey: cKey,
          title: job.title,
          sourceUrl: detail.url,
          messages: post.messages,
          dmChatId: cfg.telegramDmEnabled ? cfg.telegramDmChatId : null,
        }),
        complete: (id) => opportunityStore.updateStatus(id, 'published'),
      });
    } catch (error) {
      if (error.ambiguous && error.opportunityId) await opportunityStore.updateStatus(error.opportunityId, 'needs_review', { reject_code: 'AMBIGUOUS_TELEGRAM_SEND', reject_reason: error.message });
      throw error;
    }
    if (!outcome.claimed) {
      await store.mark(uKey, { status: 'duplicate', title: job.title, sourceUrl: detail.url });
      const duplicateOpportunityId = await saveOpportunityState({ url: detail.url, title: job.title, status: 'duplicate', reason: 'An active or recently published opportunity has the same canonical identity.', rejectCode: 'DUPLICATE_OF', data: job, apply: job.apply, firstSeenAt: detail.firstSeenAt });
      stats.duplicates++;
      if (runId) await runStore.event(runId, { level: 'info', code: 'DUPLICATE', message: `Duplicate opportunity skipped: ${job.title}`, opportunityId: duplicateOpportunityId, data: { canonicalUrl, dedupeKey } });
      return;
    }
    opportunityId = outcome.opportunityId;
    delivery = outcome.result;
  } else if (!cfg.dryRun) {
    opportunityId = await saveOpportunityState({ url: detail.url, title: job.title, status: 'discovered', data: job, apply: job.apply, firstSeenAt: detail.firstSeenAt });
    const result = await catalog.upsert(createJobRecord(job, detail));
    if (result.created) stats.catalogued++;
  }

  if (cfg.dryRun) {
    post.messages.forEach((message, index) => {
      console.log(`\n----- DRY RUN POST ${index + 1}/${post.messages.length} -----\n${message.text}\n${message.buttons ? JSON.stringify(message.buttons) : '(no button)'}\n------------------------\n`);
    });
  } else if (cfg.postingEnabled) {
    stats.posted++;
    if (cfg.telegramDmEnabled && !delivery.dmError) stats.dmPosted++;
    if (delivery.dmError) {
      const message = `Channel post succeeded but private delivery is pending for ${job.title}: ${delivery.dmError.message}`;
      stats.errors.push(message);
      log(message);
    }
    await publishLog.append({
      trigger: stats.trigger,
      status: delivery.dmError ? 'channel-posted-dm-pending' : 'posted',
      title: job.title,
      company: job.company,
      sourceUrl: detail.url,
      messageId: delivery.channelMessage && delivery.channelMessage.message_id,
      channelMessageId: delivery.channelMessage && delivery.channelMessage.message_id,
      dmMessageId: delivery.dmMessage && delivery.dmMessage.message_id,
      dmStatus: cfg.telegramDmEnabled ? (delivery.dmError ? 'pending' : 'sent') : 'not-configured',
    });
  } else {
    log(`catalogued without Telegram: ${job.title} [${src.name}]`);
    await store.mark(uKey, { status: 'catalogued', title: job.title });
    await store.mark(cKey, { status: 'catalogued', title: job.title });
  }
  if (runId) await runStore.event(runId, { level: 'info', code: 'OPPORTUNITY_PROCESSED', message: `${cfg.postingEnabled ? 'Published' : 'Catalogued'}: ${job.title}`, opportunityId, data: { canonicalUrl, dedupeKey } });
  if (cfg.postingEnabled && !cfg.dryRun) {
    const channelMessageId = delivery && delivery.channelMessage && delivery.channelMessage.message_id;
    const outcome = delivery && delivery.dmError
      ? 'posted to channel; private delivery pending'
      : cfg.telegramDmEnabled ? 'posted to channel and private chat' : 'posted';
    log(`${outcome}: ${job.title} [${src.name}]${channelMessageId ? ` https://t.me/${cfg.channelHandle.replace(/^@/, '')}/${channelMessageId}` : ''}`);
    await sleep(3000); // stay well under Telegram's channel rate limit
  }
}

async function collectTodayCandidates(sources, stats, runId = null) {
  const candidates = [];
  const today = localDateKey(new Date(), cfg.jobTimeZone);
  for (const src of sources) {
    let items;
    try {
      items = await listItems(src);
    } catch (err) {
      stats.errors.push(`${src.name}: listing failed: ${err.message}`);
      if (runId) await runStore.event(runId, { level: 'error', code: 'SOURCE_LIST_FAILED', message: `${src.name}: ${err.message}` });
      continue;
    }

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
    const fresh = items
      .filter((item) => {
        const canonical = canonicalizeUrl(item.url) || item.url;
        return !seenKeys.has('u:' + sha(item.url)) && !seenKeys.has('u:' + sha(canonical));
      })
      .sort((left, right) => {
        const leftDate = parsePublicationDate(left.publishedAt, cfg.jobTimeZone);
        const rightDate = parsePublicationDate(right.publishedAt, cfg.jobTimeZone);
        if (leftDate && rightDate) return rightDate.timestamp - leftDate.timestamp;
        if (leftDate) return -1;
        if (rightDate) return 1;
        return 0;
      })
      .slice(0, Number(src.max_items_per_run || src.maxItemsPerRun || cfg.maxLinksPerSource));

    for (const item of fresh) {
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
        stats.fetched++;
        const rawPublishedAt = detail.publishedAt || item.publishedAt || extractPublicationValue(detail.text);
        const published = parsePublicationDate(rawPublishedAt, cfg.jobTimeZone);
        const publishedAt = published ? new Date(published.timestamp).toISOString() : null;
        const freshnessDate = publishedAt || firstSeenAt;
        if (!isFresh(freshnessDate, freshnessHours, new Date(), firstSeenAt)) {
          await store.mark(uKey, { status: 'expired', title: detail.title, publishedAt: published && published.day });
          const opportunityId = await saveOpportunityState({
            url: detail.url,
            title: detail.title || item.title,
            status: 'expired',
            reason: `Outside the configured ${freshnessHours}-hour freshness window.`,
            rejectCode: 'EXPIRED',
            data: { title: detail.title || item.title, source: src.name },
            firstSeenAt,
          });
          stats.rejected++;
          if (runId) await runStore.event(runId, { level: 'info', code: 'EXPIRED', message: `Outside freshness window: ${detail.title}`, opportunityId, data: { canonicalUrl, freshnessHours, publishedAt } });
          continue;
        }
        detail.publishedAt = publishedAt;
        detail.firstSeenAt = firstSeenAt;
        if (!TECH.test(`${detail.title}\n${detail.text}`)) {
          const reason = 'No technology-role signal found in the title or listing text.';
          await store.mark(uKey, { status: 'skip-prefilter', title: detail.title, sourceUrl: detail.url, publishedAt: published && published.day, rejectCode: 'NOT_TECH', reason });
          const opportunityId = await saveOpportunityState({ url: detail.url, title: detail.title, status: 'rejected', reason, rejectCode: 'NOT_TECH', data: { title: detail.title, source: src.name }, firstSeenAt });
          stats.rejected++;
          if (runId) await runStore.event(runId, { level: 'info', code: 'NOT_TECH', message: `${detail.title || 'Listing'} rejected by technology prefilter`, opportunityId, data: { source: src.name, canonicalUrl } });
          continue;
        }
        candidates.push({ src, item: { ...item, canonicalUrl }, detail, published: published || { timestamp: Date.now(), day: today } });
      } catch (err) {
        stats.errors.push(`${src.name}: ${item.url}: ${err.message}`);
      }
      await sleep(300);
    }
  }
  candidates.sort((left, right) => right.published.timestamp - left.published.timestamp);
  stats.freshCandidates = candidates.length;
  return candidates;
}

async function runOnce(trigger = 'schedule', selectedSource = null) {
  if (running) return { skipped: true, reason: 'a run is already in progress' };
  running = true;
  const stats = {
    trigger,
    started: new Date().toISOString(),
    listed: 0,
    fetched: 0,
    candidatesChecked: 0,
    aiCandidates: 0,
    openRouterCandidates: 0,
    ruleCandidates: 0,
    geminiUnavailable: false,
    openRouterUnavailable: false,
    catalogued: 0,
    posted: 0,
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
  try {
    if (!cfg.dryRun) {
      lockAcquired = await store.acquireAutomationLock(lockOwner, lockName);
      if (!lockAcquired) {
        stats.skipped = true;
        stats.reason = 'another automation run holds the Supabase lease';
        return stats;
      }
    }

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

    const pendingChannels = cfg.postingEnabled ? await store.pendingChannelPosts() : [];
    const pendingDms = cfg.dryRun ? [] : await store.pendingDirectMessages();
    if ((cfg.postingEnabled && cfg.telegramDmEnabled) || pendingDms.length) {
      const dmChat = await checkDirectChat();
      log(`private Telegram chat verified (${dmChat.type})`);
    }

    if (pendingChannels.length) {
      const result = await retryPendingChannelPosts({
        store,
        sendPost,
        dmChatId: cfg.telegramDmEnabled ? cfg.telegramDmChatId : null,
      });
      stats.posted += result.delivered.length;
      for (const { entry, delivery } of result.delivered) {
        const pendingDedupeKey = String(entry.canonicalKey || '').replace(/^c:/, '');
        if (pendingDedupeKey) await opportunityStore.updateStatusByDedupeKey(pendingDedupeKey, 'published');
        await publishLog.append({
          trigger,
          status: delivery.dmError ? 'channel-posted-dm-pending' : 'posted',
          title: entry.title,
          sourceUrl: entry.sourceUrl,
          messageId: delivery.channelMessage && delivery.channelMessage.message_id,
          channelMessageId: delivery.channelMessage && delivery.channelMessage.message_id,
          dmMessageId: delivery.dmMessage && delivery.dmMessage.message_id,
          dmStatus: delivery.dmError ? 'pending' : cfg.telegramDmEnabled ? 'sent' : 'not-configured',
        });
        if (delivery.dmMessage) stats.dmPosted++;
      }
      for (const { entry, error } of result.failures) {
        const message = `Delivery remains incomplete for ${entry.title}: ${error.message}`;
        stats.errors.push(message);
        log(message);
      }
    }

    if (pendingDms.length) {
      const result = await retryPendingDirectMessages({
        store,
        sendPost,
        dmChatId: cfg.telegramDmChatId,
      });
      stats.dmPosted += result.delivered.length;
      for (const { entry, message } of result.delivered) {
        await publishLog.append({
          trigger,
          status: 'dm-delivered',
          title: entry.title,
          sourceUrl: entry.sourceUrl,
          messageId: message && message.message_id,
          channelMessageId: entry.channelMessageId,
        });
      }
      for (const { entry, error } of result.failures) {
        stats.errors.push(`Private delivery remains pending for ${entry.title}: ${error.message}`);
      }
    }

    const candidates = await collectTodayCandidates(sources, stats, runId);
    for (const candidate of candidates) {
      if (stats.posted >= cfg.maxPostsPerRun) break;
      try {
        await processItem(candidate.src, candidate.item, stats, candidate.detail, runId);
      } catch (err) {
        stats.errors.push(`${candidate.src.name}: ${candidate.item.url}: ${err.message}`);
        if (runId) await runStore.event(runId, { level: err.ambiguous ? 'warn' : 'error', code: err.ambiguous ? 'AMBIGUOUS_TELEGRAM_SEND' : 'CANDIDATE_FAILED', message: `${candidate.src.name}: ${err.message}`, opportunityId: err.opportunityId || null, data: { url: candidate.item.url } });
      }
      await sleep(800);
      if (stats.candidatesChecked >= cfg.maxRuleCandidatesPerRun) break;
    }
  } catch (err) {
    stats.errors.push(err.message);
  } finally {
    if (lockAcquired) {
      try {
        await store.releaseAutomationLock(lockOwner, lockName);
      } catch (err) {
        stats.errors.push(err.message);
      }
    }
    if (runId) {
      try {
        await runStore.finish(runId, stats, stats.errors.length ? 'completed_with_errors' : 'completed');
      } catch (err) {
        stats.errors.push(`run history save: ${err.message}`);
      }
    }
    running = false;
    stats.finished = new Date().toISOString();
    lastRun = stats;
    log(`run done: listed=${stats.listed} fresh=${stats.freshCandidates} posted=${stats.posted} rejected=${stats.rejected} dup=${stats.duplicates} unchanged-sources=${stats.unchangedSources} errors=${stats.errors.length}`);
    stats.errors.forEach((e) => log('  error:', e));
  }
  return stats;
}

module.exports = { runOnce, collectTodayCandidates, processItem, getLastRun: () => lastRun, isRunning: () => running };
