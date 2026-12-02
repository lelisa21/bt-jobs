const { getSupabaseClient, requireNoError } = require('../integrations/supabase');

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
    rejected: stats.rejected || 0,
    duplicates: stats.duplicates || 0,
    published: stats.posted || 0,
    errors: (stats.errors || []).length,
    details: stats,
  }).eq('id', runId);
  requireNoError(error, 'run history finish');
}

async function pruneEvents(cutoff = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString()) {
  const { data, error } = await getSupabaseClient()
    .from('run_events').delete().lt('at', cutoff).select('id');
  requireNoError(error, 'run event retention cleanup');
  return (data || []).length;
}

module.exports = { start, event, finish, pruneEvents };
