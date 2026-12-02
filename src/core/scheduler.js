const crypto = require('crypto');
const path = require('path');
const cfg = require('../config');
const pipeline = require('../jobs/pipeline');
const sourceStore = require('../storage/source-store');
const runStore = require('../storage/run-store');
const settingsStore = require('../storage/settings-store');
const seenStore = require('../storage/seen-store');
const { getSupabaseClient, requireNoError } = require('../integrations/supabase');
const { alertOwner } = require('../integrations/owner-alert');
const queueStore = require('../storage/publish-queue-store');
const publishWorker = require('../jobs/publish-worker');

let tickInFlight = null;
let interval = null;

async function heartbeat(now = new Date()) {
  await settingsStore.set('scheduler_heartbeat', now.toISOString());
}

async function alertIfNoRecentPosts(now = new Date()) {
  if (!cfg.postingEnabled) return;
  const startedAt = await settingsStore.get('automation_started_at');
  if (!startedAt) {
    await settingsStore.set('automation_started_at', now.toISOString());
    return;
  }
  if (now.getTime() - Date.parse(startedAt) < 24 * 60 * 60 * 1000) return;

  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await getSupabaseClient().from('publish_logs').select('id').gte('at', since).limit(1);
  requireNoError(error, 'recent publish health lookup');
  if (data && data.length) {
    await settingsStore.set('zero_posts_alert_at', null);
    return;
  }
  const lastAlert = await settingsStore.get('zero_posts_alert_at');
  if (!lastAlert || now.getTime() - Date.parse(lastAlert) >= 24 * 60 * 60 * 1000) {
    const sent = await alertOwner('No Telegram posts have been recorded in the last 24 hours. Check source health, posting settings, and the publish queue.');
    if (sent) await settingsStore.set('zero_posts_alert_at', now.toISOString());
  }
}

async function tick(trigger = 'tick') {
  if (tickInFlight) return tickInFlight;
  tickInFlight = (async () => {
    const owner = `${process.pid}:${crypto.randomUUID()}`;
    const lockName = 'scheduler-tick';
    const lockAcquired = await seenStore.acquireAutomationLock(owner, lockName, 1800);
    if (!lockAcquired) return { skipped: true, reason: 'another scheduler tick holds the database lease', sources: [] };
    const outcomes = [];
    try {
      if (await settingsStore.get('automation_enabled', true) === false) {
        await heartbeat();
        return { skipped: true, reason: 'automation is paused', sources: [] };
      }
      const due = await sourceStore.listDue(new Date(), cfg.maxSourcesPerTick);
      for (const source of due) {
        let stats;
        try {
          stats = await pipeline.runOnce(trigger, source);
          if (stats.skipped) {
            outcomes.push({ source: source.name, skipped: true, reason: stats.reason });
            continue;
          }
        } catch (error) {
          stats = { listed: 0, fetched: 0, errors: [error.message], posted: 0, rejected: 0, duplicates: 0, unchangedSources: 0 };
        }

        const health = await sourceStore.recordRunResult(source.id, stats);
        outcomes.push({ source: source.name, status: health.source.status, stats });
        if (health.changed && ['degraded', 'down', 'healthy'].includes(health.source.status)) {
          const note = health.source.status === 'healthy'
            ? `Source recovered: ${source.name}.`
            : `Source ${health.source.status}: ${source.name}. ${health.source.last_error || ''}`;
          await alertOwner(note);
        }
      }
      if (cfg.postingEnabled) {
        try {
          outcomes.push({ worker: await publishWorker.processOne() });
        } catch (error) {
          process.stderr.write(`[publisher] worker failed: ${error.message}\n`);
          await alertOwner(`Publish worker failed: ${error.message}`);
        }
      }
      await heartbeat();
      await alertIfNoRecentPosts();
      return { skipped: false, sourceCount: outcomes.length, sources: outcomes };
    } finally {
      await seenStore.releaseAutomationLock(owner, lockName);
    }
  })().finally(() => { tickInFlight = null; });
  return tickInFlight;
}

async function initialize() {
  const persistedDryRun = await settingsStore.get('dry_run', cfg.dryRun);
  const persistedPosting = await settingsStore.get('posting_enabled', cfg.postingEnabled);
  const persistedAi = await settingsStore.get('ai_enabled', cfg.geminiEnabled);
  cfg.dryRun = Boolean(persistedDryRun);
  cfg.postingEnabled = Boolean(persistedPosting) && !cfg.dryRun && Boolean(cfg.botToken);
  cfg.geminiEnabled = Boolean(persistedAi);
  await queueStore.ensureConfiguredChannel(cfg);
  const result = await sourceStore.seedFromFile(cfg.sourcesFile);
  if (result.inserted) process.stdout.write(`Imported ${result.inserted} source(s) from ${path.basename(cfg.sourcesFile)}.\n`);
  return result;
}

function start() {
  if (interval) return;
  tick('startup').catch((error) => {
    process.stderr.write(`[scheduler] startup tick failed: ${error.message}\n`);
    alertOwner(`Scheduler startup tick failed: ${error.message}`).catch(() => {});
  });
  interval = setInterval(() => {
    tick('scheduler').catch((error) => {
      process.stderr.write(`[scheduler] tick failed: ${error.message}\n`);
      alertOwner(`Scheduler tick failed: ${error.message}`).catch(() => {});
    });
  }, 60_000);
  interval.unref?.();
}

function stop() {
  if (interval) clearInterval(interval);
  interval = null;
}

module.exports = { initialize, tick, start, stop, alertIfNoRecentPosts };
