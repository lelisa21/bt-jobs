import supabaseModule from '../integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;

async function start(trigger, details = {}, sourceId = null) {
  const { data, error } = await getSupabaseClient()
    .from('runs')
    .insert({ trigger, details, source_id: sourceId })
    .select('id')
    .single();
  requireNoError(error, 'run history start');
  return data.id;
}

async function event(runId, { level = 'info', code = null, message, data = {}, sourceId = null, opportunityId = null }) {
  if (!runId) return;
  const { error } = await getSupabaseClient().from('run_events').insert({
    run_id: runId,
    level,
    code,
    message,
    data,
    source_id: sourceId,
    opportunity_id: opportunityId,
  });
  requireNoError(error, 'run event save');
}

async function finish(runId, stats, status) {
  if (!runId) return;
  const { error } = await getSupabaseClient().from('runs').update({
    finished_at: new Date().toISOString(),
    status,
    listed: stats.listed || 0,
    fetched: stats.fetched || 0,
    new: stats.catalogued || 0,
    queued: stats.queued || 0,
    queued_posts: stats.queuedPosts || 0,
    rejected: stats.rejected || 0,
    duplicates: stats.duplicates || 0,
    published: stats.posted || 0,
    errors: (stats.errors || []).length,
    details: stats,
  }).eq('id', runId);
  requireNoError(error, 'run history finish');
}

export default { start, event, finish };
