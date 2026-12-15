import crypto from 'crypto';
import path from 'path';
import cfg from '../config.js';
import pipeline from '../jobs/pipeline.js';
import opportunityStore from '../storage/opportunity-store.js';
import sourceStore from '../storage/source-store.js';
import settingsStore from '../storage/settings-store.js';
import seenStore from '../storage/seen-store.js';
import supabaseModule from '../integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;
import ownerAlertModule from '../integrations/owner-alert.js';
const { alertOwner } = ownerAlertModule;
import queueStore from '../storage/publish-queue-store.js';
import publishWorker from '../jobs/publish-worker.js';
import leaseRenewerModule from './lease-renewer.js';
const { startLeaseRenewal } = leaseRenewerModule;

let tickInFlight = null;
let interval = null;
let stopping = false;
const TICK_LOCK_LEASE_SECONDS = 600;

async function alertIfMemoryHigh(now = new Date()) {
  const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  if (rssMb <= cfg.memoryBudgetMb * 0.8) return;
  const lastAlert = await settingsStore.get('memory_alert_at');
  if (lastAlert && now.getTime() - Date.parse(lastAlert) < 24 * 60 * 60 * 1000) return;
  const sent = await alertOwner(`BikatTech memory usage is ${rssMb} MiB RSS (alert threshold ${Math.floor(cfg.memoryBudgetMb * 0.8)} MiB).`);
  if (sent) await settingsStore.set('memory_alert_at', now.toISOString());
}

async function alertAfterLongGap(now = new Date()) {
  const heartbeatAt = await settingsStore.get('scheduler_heartbeat');
  if (!heartbeatAt || now.getTime() - Date.parse(heartbeatAt) < 20 * 60 * 1000) return;
  const alertedAt = await settingsStore.get('scheduler_gap_alert_at');
  if (alertedAt && Date.parse(alertedAt) >= Date.parse(heartbeatAt)) return;
  const minutes = Math.floor((now.getTime() - Date.parse(heartbeatAt)) / 60_000);
  const sent = await alertOwner(`BikatTech resumed after about ${minutes} minutes without a scheduler heartbeat. Due work is catching up in bounded batches.`);
  if (sent) await settingsStore.set('scheduler_gap_alert_at', now.toISOString());
}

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
  if (stopping) return { skipped: true, reason: 'server is shutting down', sources: [] };
  if (tickInFlight) return tickInFlight;
  tickInFlight = (async () => {
    const owner = `${process.pid}:${crypto.randomUUID()}`;
    const lockName = 'scheduler-tick';
    const lockAcquired = await seenStore.acquireAutomationLock(owner, lockName, TICK_LOCK_LEASE_SECONDS);
    if (!lockAcquired) return { skipped: true, reason: 'another scheduler tick holds the database lease', sources: [] };
    const leaseRenewal = startLeaseRenewal({
      renew: () => seenStore.acquireAutomationLock(owner, lockName, TICK_LOCK_LEASE_SECONDS),
      leaseSeconds: TICK_LOCK_LEASE_SECONDS,
      onLost: (error) => process.stderr.write(`[scheduler] tick lock renewal failed: ${error.message}\n`),
    });
    const outcomes = [];
    try {
      leaseRenewal.assertHeld();
      await opportunityStore.pruneRetained()
        .then((removed) => { if (removed) process.stdout.write(`[retention] removed ${removed} expired or over-limit job record(s).\n`); })
        .catch((error) => process.stderr.write(`[retention] job data cleanup failed: ${error.message}\n`));
      leaseRenewal.assertHeld();
      if (await settingsStore.get('automation_enabled', true) === false) {
        leaseRenewal.assertHeld();
        await heartbeat();
        return { skipped: true, reason: 'automation is paused', sources: [] };
      }
      const due = await sourceStore.listDue(new Date(), cfg.maxSourcesPerTick);
      for (const source of due) {
        leaseRenewal.assertHeld();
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

        leaseRenewal.assertHeld();
        const health = await sourceStore.recordRunResult(source.id, stats);
        outcomes.push({ source: source.name, status: health.source.status, stats });
        if (health.changed && ['degraded', 'down', 'healthy'].includes(health.source.status)) {
          const note = health.source.status === 'healthy'
            ? `Source recovered: ${source.name}.`
            : `Source ${health.source.status}: ${source.name}. ${health.source.last_error || ''}`;
          await alertOwner(note);
          leaseRenewal.assertHeld();
        }
      }
      leaseRenewal.assertHeld();
      if (cfg.postingEnabled) {
        try {
          outcomes.push({ worker: await publishWorker.processOne() });
        } catch (error) {
          process.stderr.write(`[publisher] worker failed: ${error.message}\n`);
          await alertOwner(`Publish worker failed: ${error.message}`);
        }
      }
      leaseRenewal.assertHeld();
      await heartbeat();
      leaseRenewal.assertHeld();
      await alertIfMemoryHigh().catch((error) => process.stderr.write(`[memory] alert check failed: ${error.message}\n`));
      leaseRenewal.assertHeld();
      await alertIfNoRecentPosts();
      return { skipped: false, sourceCount: outcomes.length, sources: outcomes };
    } finally {
      await leaseRenewal.stop();
      await seenStore.releaseAutomationLock(owner, lockName);
    }
  })().finally(() => { tickInFlight = null; });
  return tickInFlight;
}

async function initialize() {
  await alertAfterLongGap();
  const persistedDryRun = await settingsStore.get('dry_run', cfg.dryRun);
  const persistedPosting = await settingsStore.get('posting_enabled', cfg.postingEnabled);
  const persistedMaxPostsPerRun = await settingsStore.get('max_posts_per_run', cfg.maxPostsPerRun);
  const persistedAi = await settingsStore.get('ai_enabled', cfg.geminiEnabled);
  const persistedGeminiKey = await settingsStore.get('GEMINI_API_KEY', cfg.geminiKey);
  const persistedOpenRouterKey = await settingsStore.get('OPENROUTER_API_KEY', cfg.openRouterApiKey);
  const persistedGeminiModel = await settingsStore.get('GEMINI_MODEL', cfg.geminiModel);
  const persistedOpenRouterModel = await settingsStore.get('OPENROUTER_MODEL', cfg.openRouterModel);
  const persistedOpenRouterEnabled = await settingsStore.get('OPENROUTER_ENABLED', cfg.openRouterEnabled);
  if (!Number.isInteger(persistedMaxPostsPerRun) || persistedMaxPostsPerRun < 1) {
    throw new Error('max_posts_per_run must be a positive integer');
  }
  cfg.dryRun = Boolean(persistedDryRun);
  cfg.postingEnabled = Boolean(persistedPosting) && !cfg.dryRun && Boolean(cfg.botToken);
  cfg.maxPostsPerRun = persistedMaxPostsPerRun;
  cfg.geminiEnabled = Boolean(persistedAi);
  cfg.geminiKey = persistedGeminiKey || '';
  cfg.openRouterApiKey = persistedOpenRouterKey || '';
  cfg.geminiModel = persistedGeminiModel || '';
  cfg.openRouterModel = persistedOpenRouterModel || '';
  cfg.openRouterEnabled = Boolean(persistedOpenRouterEnabled);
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
  stopping = true;
  if (interval) clearInterval(interval);
  interval = null;
}

async function shutdown(timeoutMs = 9000) {
  stop();
  if (!tickInFlight) return true;
  let timer;
  const drained = await Promise.race([
    tickInFlight.then(() => true, () => true),
    new Promise((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs)); }),
  ]);
  clearTimeout(timer);
  return drained;
}

export default { initialize, tick, start, stop, shutdown, isStopping: () => stopping, alertIfNoRecentPosts };
