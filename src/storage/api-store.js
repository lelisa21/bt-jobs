import supabaseModule from '../integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;
const client = () => getSupabaseClient();

async function listOpportunities({ status, category, source, q, from, to, reject_code, limit, offset, publishedOnly = false }) {
  let query = client().from('opportunities').select('id,category,source_id,source_url,status,reject_reason,reject_code,relevance_score,data,apply,first_seen_at,updated_at,published_at_source,deadline', { count: 'exact' });
  if (publishedOnly) query = query.eq('status', 'published');
  if (status) query = query.eq('status', status);
  if (category) query = query.eq('category', category);
  if (source) query = query.eq('source_id', source);
  if (reject_code) query = query.eq('reject_code', reject_code);
  if (from) query = query.gte('first_seen_at', from);
  if (to) query = query.lte('first_seen_at', to);
  if (q) query = query.ilike('data->>title', `%${q}%`);
  const { data, error, count } = await query.order('first_seen_at', { ascending: false }).range(offset, offset + limit - 1);
  requireNoError(error, 'opportunity list');
  return { items: data || [], total: count || 0 };
}

async function opportunity(id) {
  const { data, error } = await client().from('opportunities').select('*').eq('id', id).maybeSingle();
  requireNoError(error, 'opportunity lookup'); return data;
}
async function eventsForOpportunity(id) {
  const { data, error } = await client().from('run_events').select('*').eq('opportunity_id', id).order('at', { ascending: true }).limit(200);
  requireNoError(error, 'opportunity events'); return data || [];
}
async function dashboard() {
  const db = client();
  const [opps, sources, queue, runs, logs] = await Promise.all([
    db.from('opportunities').select('status,first_seen_at', { count: 'exact' }).limit(1000),
    db.from('sources').select('id,status,enabled', { count: 'exact' }),
    db.from('publish_queue').select('id,status', { count: 'exact' }).eq('status', 'queued'),
    db.from('runs').select('*').order('started_at', { ascending: false }).limit(1),
    db.from('publish_logs').select('id,at,status').gte('at', new Date(Date.now() - 7 * 86400000).toISOString()),
  ]);
  [opps, sources, queue, runs, logs].forEach((r) => requireNoError(r.error, 'dashboard read'));
  const rows = opps.data || [];
  const since = Date.now() - 86400000;
  return { counts: { opportunities: opps.count || 0, sources: sources.count || 0, queued: queue.count || 0 }, last24h: rows.filter((r) => Date.parse(r.first_seen_at) >= since).length, last7d: (logs.data || []).length, sourceHealth: (sources.data || []).reduce((o, s) => (o[s.status] = (o[s.status] || 0) + 1, o), {}), lastRun: runs.data && runs.data[0] || null };
}
async function listRuns(limit = 50, offset = 0) { const { data, error, count } = await client().from('runs').select('*', { count: 'exact' }).order('started_at', { ascending: false }).range(offset, offset + limit - 1); requireNoError(error, 'run list'); return { items: data || [], total: count || 0 }; }
async function run(id) { const db = client(); const [a,b] = await Promise.all([db.from('runs').select('*').eq('id', id).maybeSingle(), db.from('run_events').select('*').eq('run_id',id).order('at').limit(500)]); requireNoError(a.error, 'run lookup'); requireNoError(b.error, 'run events'); return a.data && {...a.data, events:b.data||[]}; }
async function listChannels() { const {data,error}=await client().from('channels').select('*').order('name'); requireNoError(error,'channel list'); return data||[]; }
async function saveOpportunity(id, values) { const {data,error}=await client().from('opportunities').update({...values,updated_at:new Date().toISOString()}).eq('id',id).select('*').maybeSingle(); requireNoError(error,'opportunity update'); return data; }
async function createOpportunity(values) { const {data,error}=await client().from('opportunities').insert(values).select('*').single(); requireNoError(error,'opportunity create'); return data; }
async function updateQueue(opportunityId, values) { const {error}=await client().from('publish_queue').update(values).eq('opportunity_id',opportunityId); requireNoError(error,'publish queue update'); }
export default { listOpportunities, opportunity, eventsForOpportunity, dashboard, listRuns, run, listChannels, saveOpportunity, createOpportunity, updateQueue };
