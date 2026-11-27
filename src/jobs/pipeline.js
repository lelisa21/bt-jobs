const crypto = require('crypto');
const cfg = require('../config');
const store = require('../storage/seen-store');
const { listItems, fetchDetail, loadSources, sleep } = require('../sources/scraper');
const { extractJob } = require('../integrations/gemini');
const { buildPost } = require('../presentation/telegram-post');
const { sendPost, checkChannelAdmin } = require('../integrations/telegram');
const catalog = require('../storage/job-catalog-store');
const publishLog = require('../storage/publish-log-store');
const { createJobRecord } = require('./job-record');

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

async function processItem(src, item, stats) {
  const uKey = 'u:' + sha(item.url);
  const detail = await fetchDetail(src, item);
  stats.fetched++;

  if (!TECH.test(`${detail.title}\n${detail.text.slice(0, 2500)}`)) {
    store.mark(uKey, { status: 'skip-prefilter', title: detail.title });
    stats.rejected++;
    return;
  }

  stats.aiCandidates++;
  const job = await extractJob(detail); // throws on failure -> NOT marked, retried next cycle
  if (!job.is_relevant || !job.title) {
    store.mark(uKey, { status: 'rejected', title: detail.title });
    stats.rejected++;
    log(`rejected: ${detail.title} (${job.reason || 'not tech'})`);
    return;
  }

  const today = new Date().toISOString().slice(0, 10);
  if (job.deadline_iso && job.deadline_iso < today) {
    store.mark(uKey, { status: 'expired', title: job.title });
    stats.rejected++;
    return;
  }

  if (!cfg.dryRun) {
    const result = catalog.upsert(createJobRecord(job, detail));
    if (result.created) stats.catalogued++;
  }

  const cKey = 'c:' + sha(norm(job.title) + '|' + norm(job.company));
  if (store.has(cKey)) {
    store.mark(uKey, { status: 'duplicate', title: job.title });
    stats.duplicates++;
    return;
  }

  const { text, buttons } = buildPost(job, detail, cfg.channelHandle, cfg.cvStudioUrl);
  if (cfg.dryRun) {
    console.log('\n----- DRY RUN POST -----\n' + text + '\n' + (buttons ? JSON.stringify(buttons) : '(no button)') + '\n------------------------\n');
  } else if (cfg.postingEnabled) {
    const result = await sendPost({ text, buttons });
    stats.posted++;
    try {
      publishLog.append({
        trigger: stats.trigger,
        status: 'posted',
        title: job.title,
        company: job.company,
        sourceUrl: detail.url,
        messageId: result && result.message_id,
        chatId: result && result.chat && result.chat.id,
      });
    } catch (err) {
      log(`publish audit log failed: ${err.message}`);
    }
  } else {
    log(`catalogued without Telegram: ${job.title} [${src.name}]`);
  }
  store.mark(uKey, { status: cfg.postingEnabled ? 'posted' : 'catalogued', title: job.title });
  store.mark(cKey, { status: cfg.postingEnabled ? 'posted' : 'catalogued', title: job.title });
  if (cfg.postingEnabled && !cfg.dryRun) {
    log(`posted: ${job.title} [${src.name}]`);
    await sleep(3000); // stay well under Telegram's channel rate limit
  }
}

async function seed(sources, getItems = listItems, markMany = store.markMany) {
  const keys = [];
  const errors = [];
  for (const src of sources) {
    try {
      const items = await getItems(src);
      if (!items.length) {
        errors.push(`${src.name}: seed returned 0 listings; refusing to initialize deduplication state`);
        continue;
      }
      keys.push(...items.map((i) => 'u:' + sha(i.url)));
    } catch (err) {
      const message = `${src.name}: seed failed: ${err.message}`;
      errors.push(message);
      log(message);
    }
  }
  if (errors.length) return { count: 0, errors };

  markMany(keys, { status: 'seeded' });
  log(`seeded ${keys.length} existing listings without posting`);
  return { count: keys.length, errors };
}

async function runOnce(trigger = 'schedule') {
  if (running) return { skipped: true, reason: 'a run is already in progress' };
  running = true;
  const stats = { trigger, started: new Date().toISOString(), listed: 0, fetched: 0, aiCandidates: 0, catalogued: 0, posted: 0, rejected: 0, duplicates: 0, errors: [] };
  try {
    const sources = loadSources();
    if (!sources.length) throw new Error('No enabled sources (check sources.json / RESOURCE_URL)');

    if (cfg.seedFirstRun && store.isEmpty() && !cfg.dryRun) {
      const result = await seed(sources);
      stats.seeded = result.count;
      if (result.errors.length) {
        stats.errors.push(...result.errors);
        stats.errors.push('First-run seeding incomplete; no listings were marked seen. Fix source errors and retry.');
      }
      return stats;
    }

    if (cfg.postingEnabled && !channelVerified) {
      const channel = await checkChannelAdmin();
      channelVerified = true;
      log(`channel verified: ${channel.chat.title || cfg.channelId} (bot @${channel.bot.username || channel.bot.id})`);
    }

    outer: for (const src of sources) {
      let items;
      try {
        items = await listItems(src);
      } catch (err) {
        stats.errors.push(`${src.name}: listing failed: ${err.message}`);
        continue;
      }
      stats.listed += items.length;
      if (!cfg.dryRun) catalog.touchSourceListings(src.name, items);
      if (!items.length) stats.errors.push(`${src.name}: 0 links found (selectors may need tuning: npm run test-source -- ${src.name})`);

      const fresh = items.filter((i) => !store.has('u:' + sha(i.url))).slice(0, cfg.maxLinksPerSource);
      for (const item of fresh) {
        if (stats.posted >= cfg.maxPostsPerRun) break outer;
        try {
          await processItem(src, item, stats);
        } catch (err) {
          stats.errors.push(`${src.name}: ${item.url}: ${err.message}`);
        }
        await sleep(800);
        if (stats.aiCandidates >= cfg.maxAiJobsPerRun) break outer;
      }
    }
  } catch (err) {
    stats.errors.push(err.message);
  } finally {
    running = false;
    stats.finished = new Date().toISOString();
    lastRun = stats;
    log(`run done: catalogued=${stats.catalogued} posted=${stats.posted} rejected=${stats.rejected} dup=${stats.duplicates} errors=${stats.errors.length}`);
    stats.errors.forEach((e) => log('  error:', e));
  }
  return stats;
}

module.exports = { runOnce, seed, getLastRun: () => lastRun, isRunning: () => running };
