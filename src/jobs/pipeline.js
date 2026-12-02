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

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const log = (...a) => console.log(new Date().toISOString(), ...a);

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

async function processItem(src, item, stats, preparedDetail = null) {
  const uKey = 'u:' + sha(item.url);
  const detail = preparedDetail || await fetchDetail(src, item);
  if (!preparedDetail) stats.fetched++;

  if (!TECH.test(`${detail.title}\n${detail.text}`)) {
    await store.mark(uKey, { status: 'skip-prefilter', title: detail.title });
    stats.rejected++;
    return;
  }

  stats.candidatesChecked++;
  let job;
  const useGemini = cfg.geminiEnabled && Boolean(cfg.geminiKey) && !stats.geminiUnavailable;
  const useOpenRouter = cfg.openRouterEnabled && Boolean(cfg.openRouterApiKey) && !stats.openRouterUnavailable;
  if (useGemini) {
    stats.aiCandidates++;
    try {
      job = enrichJobWithListingDetails(await extractJob(detail), detail);
    } catch (err) {
      stats.geminiUnavailable = true;
      const warning = `Gemini unavailable (${err.message}); ${useOpenRouter ? 'trying OpenRouter fallback.' : 'using rule-based extraction.'}`;
      stats.warnings.push(warning);
      log(warning);
    }
  }
  if (!job && useOpenRouter) {
    stats.aiCandidates++;
    stats.openRouterCandidates++;
    try {
      job = enrichJobWithListingDetails(await extractOpenRouterJob(detail), detail);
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
    await store.mark(uKey, { status: 'rule-rejected', title: detail.title });
    stats.rejected++;
    log(`rule-based filter rejected: ${detail.title}`);
    return;
  }

  if (!job.is_relevant || !job.title) {
    await store.mark(uKey, { status: 'rejected', title: detail.title });
    stats.rejected++;
    log(`rejected: ${detail.title} (${job.reason || 'not tech'})`);
    return;
  }

  const today = localDateKey(new Date(), cfg.jobTimeZone);
  if (job.deadline_iso && job.deadline_iso < today) {
    await store.mark(uKey, { status: 'expired', title: job.title });
    stats.rejected++;
    return;
  }

  if (!cfg.dryRun) {
    const result = await catalog.upsert(createJobRecord(job, detail));
    if (result.created) stats.catalogued++;
  }

  const cKey = 'c:' + sha(norm(job.title) + '|' + norm(job.company));
  const canonicalListing = await store.get(cKey);
  if (canonicalListing && canonicalListing.status !== 'catalogued') {
    await store.mark(uKey, { status: 'duplicate', title: job.title });
    stats.duplicates++;
    return;
  }

  const post = buildPost(job, detail, cfg.channelHandle);
  let delivery = null;
  if (cfg.dryRun) {
    post.messages.forEach((message, index) => {
      console.log(`\n----- DRY RUN POST ${index + 1}/${post.messages.length} -----\n${message.text}\n${message.buttons ? JSON.stringify(message.buttons) : '(no button)'}\n------------------------\n`);
    });
  } else if (cfg.postingEnabled) {
    delivery = await deliverPost({
      store,
      sendPost,
      sourceKey: uKey,
      canonicalKey: cKey,
      title: job.title,
      sourceUrl: detail.url,
      messages: post.messages,
      dmChatId: cfg.telegramDmEnabled ? cfg.telegramDmChatId : null,
    });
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
  if (cfg.postingEnabled && !cfg.dryRun) {
    const channelMessageId = delivery && delivery.channelMessage && delivery.channelMessage.message_id;
    const outcome = delivery && delivery.dmError
      ? 'posted to channel; private delivery pending'
      : cfg.telegramDmEnabled ? 'posted to channel and private chat' : 'posted';
    log(`${outcome}: ${job.title} [${src.name}]${channelMessageId ? ` https://t.me/${cfg.channelHandle.replace(/^@/, '')}/${channelMessageId}` : ''}`);
    await sleep(3000); // stay well under Telegram's channel rate limit
  }
}

async function collectTodayCandidates(sources, stats) {
  const candidates = [];
  const today = localDateKey(new Date(), cfg.jobTimeZone);
  for (const src of sources) {
    let items;
    try {
      items = await listItems(src);
    } catch (err) {
      stats.errors.push(`${src.name}: listing failed: ${err.message}`);
      continue;
    }

    stats.listed += items.length;
    if (!items.length) stats.errors.push(`${src.name}: 0 listings found; check its URL and selectors in sources.json`);

    const seenKeys = await store.hasMany(items.map((item) => 'u:' + sha(item.url)));
    const fresh = items
      .filter((item) => !seenKeys.has('u:' + sha(item.url)))
      .sort((left, right) => {
        const leftDate = parsePublicationDate(left.publishedAt, cfg.jobTimeZone);
        const rightDate = parsePublicationDate(right.publishedAt, cfg.jobTimeZone);
        if (leftDate && rightDate) return rightDate.timestamp - leftDate.timestamp;
        if (leftDate) return -1;
        if (rightDate) return 1;
        return 0;
      })
      .slice(0, cfg.maxLinksPerSource);

    for (const item of fresh) {
      try {
        const detail = await fetchDetail(src, item);
        stats.fetched++;
        const rawPublishedAt = detail.publishedAt || item.publishedAt || extractPublicationValue(detail.text);
        const published = parsePublicationDate(rawPublishedAt, cfg.jobTimeZone);
        const uKey = 'u:' + sha(item.url);
        if (!published) {
          await store.mark(uKey, { status: 'missing-published-date', title: detail.title });
          stats.missingPublishedDate++;
          continue;
        }
        if (published.day !== today) {
          await store.mark(uKey, {
            status: 'not-published-today',
            title: detail.title,
            publishedAt: published.day,
          });
          stats.notToday++;
          continue;
        }

        detail.publishedAt = published.day;
        if (!TECH.test(`${detail.title}\n${detail.text}`)) {
          await store.mark(uKey, { status: 'skip-prefilter', title: detail.title, publishedAt: published.day });
          stats.rejected++;
          continue;
        }
        candidates.push({ src, item, detail, published });
      } catch (err) {
        stats.errors.push(`${src.name}: ${item.url}: ${err.message}`);
      }
      await sleep(300);
    }
  }
  candidates.sort((left, right) => right.published.timestamp - left.published.timestamp);
  stats.todayCandidates = candidates.length;
  return candidates;
}

async function runOnce(trigger = 'schedule') {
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
    notToday: 0,
    missingPublishedDate: 0,
    todayCandidates: 0,
    warnings: [],
    errors: [],
  };
  if (cfg.dryRun && (cfg.supabaseUrl || cfg.supabaseKey) && !cfg.supabaseConfigured) {
    const warning = 'Supabase is not configured with a project-root URL and server key; preview will skip saved deduplication state.';
    stats.warnings.push(warning);
    log(warning);
  }
  const lockOwner = `${process.pid}:${crypto.randomUUID()}`;
  let lockAcquired = false;
  try {
    if (!cfg.dryRun) {
      lockAcquired = await store.acquireAutomationLock(lockOwner);
      if (!lockAcquired) {
        stats.skipped = true;
        stats.reason = 'another automation run holds the Supabase lease';
        return stats;
      }
    }

    const sources = loadSources();
    if (!sources.length) throw new Error('No enabled sources (check sources.json / RESOURCE_URL)');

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

    if (!cfg.postingEnabled && !cfg.dryRun) return stats;

    const candidates = await collectTodayCandidates(sources, stats);
    for (const candidate of candidates) {
      if (stats.posted >= cfg.maxPostsPerRun) break;
      try {
        await processItem(candidate.src, candidate.item, stats, candidate.detail);
      } catch (err) {
        stats.errors.push(`${candidate.src.name}: ${candidate.item.url}: ${err.message}`);
      }
      await sleep(800);
      if (stats.candidatesChecked >= cfg.maxRuleCandidatesPerRun) break;
    }
  } catch (err) {
    stats.errors.push(err.message);
  } finally {
    if (lockAcquired) {
      try {
        await store.releaseAutomationLock(lockOwner);
      } catch (err) {
        stats.errors.push(err.message);
      }
    }
    running = false;
    stats.finished = new Date().toISOString();
    lastRun = stats;
    log(`run done: listed=${stats.listed} today=${stats.todayCandidates} not-today=${stats.notToday} undated=${stats.missingPublishedDate} posted=${stats.posted} rejected=${stats.rejected} dup=${stats.duplicates} errors=${stats.errors.length}`);
    stats.errors.forEach((e) => log('  error:', e));
  }
  return stats;
}

module.exports = { runOnce, collectTodayCandidates, getLastRun: () => lastRun, isRunning: () => running };
