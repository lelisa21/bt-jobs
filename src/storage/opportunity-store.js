import supabaseModule from '../integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;
import dedupeModule from '../jobs/dedupe.js';
const { isSimilarJob } = dedupeModule;

function isUniqueViolation(error) {
  return Boolean(error && (error.code === '23505' || /duplicate key/i.test(error.message || '')));
}

async function existsCanonical(canonicalUrl, since) {
  const { data, error } = await getSupabaseClient()
    .from('opportunities')
    .select('id')
    .eq('canonical_url', canonicalUrl)
    .gte('first_seen_at', since)
    .in('status', ['queued', 'publishing', 'published'])
    .limit(1);
  requireNoError(error, 'canonical opportunity lookup');
  return Boolean(data && data.length);
}

async function firstSeenCanonical(canonicalUrl) {
  const { data, error } = await getSupabaseClient()
    .from('opportunities')
    .select('first_seen_at')
    .eq('canonical_url', canonicalUrl)
    .order('first_seen_at', { ascending: true })
    .limit(1);
  requireNoError(error, 'canonical opportunity first-seen lookup');
  return data && data[0] ? data[0].first_seen_at : null;
}

async function findSimilarJob(job, now = new Date()) {
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await getSupabaseClient()
    .from('opportunities')
    .select('id,data,apply,source_url,first_seen_at')
    .eq('category', 'job')
    .in('status', ['queued', 'publishing', 'published'])
    .gte('first_seen_at', since)
    .limit(500);
  requireNoError(error, 'similar opportunity lookup');
  return (data || []).find((row) => isSimilarJob(job, { ...row, title: row.data && row.data.title })) || null;
}

async function recordState(opportunity) {
  const status = opportunity.status || 'rejected';
  const client = getSupabaseClient();
  const { data: existing, error: lookupError } = await client.from('opportunities')
    .select('id')
    .eq('canonical_url', opportunity.canonicalUrl)
    .eq('status', status)
    .limit(1);
  requireNoError(lookupError, 'rejected opportunity lookup');
  const row = {
    category: opportunity.category || 'job',
    source_id: opportunity.sourceId || null,
    source_url: opportunity.sourceUrl,
    canonical_url: opportunity.canonicalUrl,
    dedupe_key: opportunity.dedupeKey,
    content_hash: opportunity.contentHash || null,
    status,
    reject_reason: opportunity.reason,
    reject_code: opportunity.rejectCode,
    relevance_score: opportunity.relevanceScore ?? null,
    extraction_method: opportunity.extractionMethod || 'rules',
    data: opportunity.data || {},
    apply: opportunity.apply || {},
    last_seen_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  if (existing && existing[0]) {
    const { error } = await client.from('opportunities').update(row).eq('id', existing[0].id);
    requireNoError(error, 'opportunity state update');
    return existing[0].id;
  }
  const { data, error } = await client.from('opportunities').insert({
    ...row,
    first_seen_at: opportunity.firstSeenAt || new Date().toISOString(),
  }).select('id').single();
  requireNoError(error, 'opportunity state save');
  return data.id;
}

async function claimForPublish(opportunity) {
  const row = {
    category: opportunity.category || 'job',
    source_id: opportunity.sourceId || null,
    source_url: opportunity.sourceUrl,
    canonical_url: opportunity.canonicalUrl,
    dedupe_key: opportunity.dedupeKey,
    content_hash: opportunity.contentHash || null,
    status: 'publishing',
    extraction_method: opportunity.extractionMethod || 'rules',
    data: opportunity.data || {},
    apply: opportunity.apply || {},
    published_at_source: opportunity.publishedAtSource || null,
    deadline: opportunity.deadline || null,
    first_seen_at: opportunity.firstSeenAt || new Date().toISOString(),
    last_seen_at: new Date().toISOString(),
  };
  const { data, error } = await getSupabaseClient()
    .rpc('claim_opportunity_for_publish', { p_opportunity: row });
  if (isUniqueViolation(error)) return { claimed: false, opportunityId: null };
  requireNoError(error, 'opportunity publish claim');
  const result = Array.isArray(data) ? data[0] : data;
  const claim = { claimed: Boolean(result && result.claimed), opportunityId: result && result.opportunity_id || null };
  if (claim.claimed && opportunity.relevanceScore !== undefined && opportunity.relevanceScore !== null) {
    const { error: scoreError } = await getSupabaseClient().from('opportunities')
      .update({
        relevance_score: opportunity.relevanceScore,
        category: opportunity.category || 'job',
        source_id: opportunity.sourceId || null,
      }).eq('id', claim.opportunityId);
    requireNoError(scoreError, 'opportunity relevance score update');
  }
  return claim;
}

async function updateStatus(id, status, extra = {}) {
  if (!id) return;
  const { error } = await getSupabaseClient()
    .from('opportunities')
    .update({ status, updated_at: new Date().toISOString(), ...extra })
    .eq('id', id);
  requireNoError(error, 'opportunity status update');
}

async function updateStatusByDedupeKey(dedupeKey, status, extra = {}) {
  const { error } = await getSupabaseClient()
    .from('opportunities')
    .update({ status, updated_at: new Date().toISOString(), ...extra })
    .eq('dedupe_key', dedupeKey);
  requireNoError(error, 'opportunity status update by dedupe key');
}

async function pruneRetained() {
  const { data, error } = await getSupabaseClient().rpc('prune_job_data');
  requireNoError(error, 'job data retention cleanup');
  if (!Number.isInteger(data) || data < 0) throw new Error('Job data retention cleanup returned an invalid deletion count.');
  return data;
}

export default { existsCanonical, firstSeenCanonical, findSimilarJob, recordState, claimForPublish, updateStatus, updateStatusByDedupeKey, pruneRetained };
