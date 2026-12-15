import test from 'node:test';
import assert from 'node:assert/strict';
import cfg from '../src/config.js';
import supabase from '../src/integrations/supabase.js';
import catalog from '../src/storage/job-catalog-store.js';

let channels = [];
let queuedRows = [];
let runUpdate = null;
const originalGetSupabaseClient = supabase.getSupabaseClient;
supabase.getSupabaseClient = () => ({
  from(table) {
    if (table === 'channels') {
      const query = {
        select() { return query; },
        eq() { return query; },
        order() { return query; },
        then(resolve, reject) { return Promise.resolve({ data: channels, error: null }).then(resolve, reject); },
      };
      return query;
    }
    if (table === 'publish_queue') {
      return {
        upsert(rows) {
          queuedRows = rows;
          return {
            select() {
              return Promise.resolve({ data: rows.map((_, index) => ({ id: `queue-${index}` })), error: null });
            },
          };
        },
      };
    }
    if (table === 'runs') {
      return {
        update(values) {
          runUpdate = values;
          return { eq: async () => ({ error: null }) };
        },
      };
    }
    throw new Error(`Unexpected table: ${table}`);
  },
});

const queueStore = (await import('../src/storage/publish-queue-store.js')).default;
const opportunityStore = (await import('../src/storage/opportunity-store.js')).default;
const runStore = (await import('../src/storage/run-store.js')).default;
const { processCandidates, processItem } = (await import('../src/jobs/pipeline.js')).default;
const originalUpdateStatus = opportunityStore.updateStatus;

test.after(() => {
  supabase.getSupabaseClient = originalGetSupabaseClient;
  opportunityStore.updateStatus = originalUpdateStatus;
});

test('collection run cap counts queued opportunities without truncating channel fan-out', async (t) => {
  const original = {
    postingEnabled: cfg.postingEnabled,
    maxPostsPerRun: cfg.maxPostsPerRun,
    maxRuleCandidatesPerRun: cfg.maxRuleCandidatesPerRun,
  };
  t.after(() => Object.assign(cfg, original));

  cfg.postingEnabled = true;
  cfg.maxPostsPerRun = 1;
  cfg.maxRuleCandidatesPerRun = 50;
  let processed = 0;
  const stats = { queued: 0, queuedPosts: 0, candidatesChecked: 0, errors: [] };
  const candidates = Array.from({ length: 3 }, (_, index) => ({
    src: { name: 'Test source' },
    item: { url: `https://example.test/jobs/${index}` },
    detail: {},
  }));

  await processCandidates(candidates, stats, null, async (_source, _item, runStats) => {
    processed++;
    runStats.queued += 3;
    runStats.queuedPosts++;
    runStats.candidatesChecked++;
  });

  assert.equal(processed, 1);
  assert.equal(stats.queued, 3);
  assert.equal(stats.queuedPosts, 1);
});

test('queue routing preserves delivery to every matching channel', async () => {
  channels = [
    { id: 'channel-a', name: 'A', categories: ['job'] },
    { id: 'channel-b', name: 'B', categories: ['job'] },
    { id: 'channel-c', name: 'C', categories: ['job'] },
  ];
  queuedRows = [];
  opportunityStore.updateStatus = async () => {};

  const result = await queueStore.enqueueOpportunity('opportunity-1', 'job');

  assert.equal(result.enqueued, 3);
  assert.equal(result.channelCount, 3);
  assert.deepEqual(queuedRows.map((row) => row.channel_id), ['channel-a', 'channel-b', 'channel-c']);
});

test('processing one opportunity counts its full channel fan-out as one queued post', async (t) => {
  const originalConfig = {
    dryRun: cfg.dryRun,
    postingEnabled: cfg.postingEnabled,
    supabaseConfigured: cfg.supabaseConfigured,
    geminiEnabled: cfg.geminiEnabled,
  };
  const original = {
    findSimilarJob: opportunityStore.findSimilarJob,
    claimForPublish: opportunityStore.claimForPublish,
    updateStatus: opportunityStore.updateStatus,
    upsertCatalog: catalog.upsert,
  };
  t.after(() => {
    Object.assign(cfg, originalConfig);
    opportunityStore.findSimilarJob = original.findSimilarJob;
    opportunityStore.claimForPublish = original.claimForPublish;
    opportunityStore.updateStatus = original.updateStatus;
    catalog.upsert = original.upsertCatalog;
  });

  cfg.dryRun = false;
  cfg.postingEnabled = true;
  cfg.supabaseConfigured = false;
  cfg.geminiEnabled = false;
  channels = [
    { id: 'channel-a', categories: ['job'] },
    { id: 'channel-b', categories: ['job'] },
    { id: 'channel-c', categories: ['job'] },
  ];
  queuedRows = [];
  opportunityStore.findSimilarJob = async () => null;
  opportunityStore.claimForPublish = async () => ({ claimed: true, opportunityId: 'opportunity-1' });
  opportunityStore.updateStatus = async () => {};
  catalog.upsert = async () => ({ created: true });

  const stats = { queued: 0, queuedPosts: 0, candidatesChecked: 0, aiCandidates: 0, aiCalls: 0, ruleCandidates: 0, warnings: [], errors: [] };
  await processItem(
    { id: 'source-1', name: 'Example Jobs', url: 'https://jobs.example/jobs', categories: ['job'] },
    { title: 'Senior Software Engineer', url: 'https://jobs.example/job/senior-software-engineer' },
    stats,
    {
      title: 'Senior Software Engineer',
      url: 'https://jobs.example/job/senior-software-engineer',
      source: 'Example Jobs',
      firstSeenAt: new Date().toISOString(),
      text: [
        'About the Job',
        'Build and maintain web applications and software systems for customers across Ethiopia.',
        'Responsibilities',
        'Design backend services and review code with the engineering team.',
        'Requirements',
        'Bachelor degree in computer science and at least three years of software development experience.',
        'How to Apply',
        'Submit your application through the company online form.',
      ].join('\n'),
      candidates: ['"Apply Here" -> https://jobs.example/job-application/senior-software-engineer'],
    },
    null,
    { aiEnhancer: { enabled: false } },
  );

  assert.equal(stats.queued, 3);
  assert.equal(stats.queuedPosts, 1);
});

test('run history stores queued deliveries separately from successful publication', async () => {
  runUpdate = null;

  await runStore.finish('run-1', { catalogued: 4, queued: 3, queuedPosts: 2, posted: 0, rejected: 1, errors: [] }, 'completed');

  assert.equal(runUpdate.new, 4);
  assert.equal(runUpdate.queued, 3);
  assert.equal(runUpdate.queued_posts, 2);
  assert.equal(runUpdate.published, 0);
});
