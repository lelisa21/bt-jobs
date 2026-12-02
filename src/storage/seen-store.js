const cfg = require('../config');
const { getSupabaseClient, requireNoError } = require('../integrations/supabase');

async function has(key) {
  return Boolean(await get(key));
}

async function get(key) {
  if (cfg.dryRun && !cfg.supabaseConfigured) return false;
  const { data, error } = await getSupabaseClient()
    .from('seen_listings')
    .select('key,status,title,source_url,metadata,channel_message_id,dm_message_id')
    .eq('key', key)
    .maybeSingle();
  requireNoError(error, 'seen-listing lookup');
  return data || null;
}

async function hasMany(keys) {
  if (!keys.length) return new Set();
  if (cfg.dryRun && !cfg.supabaseConfigured) return new Set();
  const { data, error } = await getSupabaseClient()
    .from('seen_listings')
    .select('key,status')
    .in('key', keys);
  requireNoError(error, 'seen-listing lookup');
  const reconsiderable = new Set(['not-published-today', 'missing-published-date', 'candidate-discovered']);
  return new Set((data || []).filter((row) => !reconsiderable.has(row.status)).map((row) => row.key));
}

async function mark(key, meta = {}) {
  if (cfg.dryRun) return;
  const { error } = await getSupabaseClient()
    .from('seen_listings')
    .upsert({
      key,
      status: meta.status || 'seen',
      title: meta.title || null,
      source_url: meta.sourceUrl || null,
      published_at: meta.publishedAt || null,
      dm_pending: meta.dmPending === true,
      dm_text: meta.dmText || null,
      dm_buttons: meta.dmButtons || null,
      channel_message_id: meta.channelMessageId || null,
      dm_message_id: meta.dmMessageId || null,
      metadata: meta,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'key' });
  requireNoError(error, 'seen-listing save');
}

async function pendingDirectMessages() {
  if (cfg.dryRun) return [];
  const { data, error } = await getSupabaseClient()
    .from('seen_listings')
    .select('key,title,source_url,dm_text,dm_buttons,channel_message_id,dm_message_id,metadata')
    .eq('dm_pending', true)
    .order('updated_at', { ascending: true });
  requireNoError(error, 'pending private-delivery lookup');
  return (data || []).map((row) => ({
    key: row.key,
    entry: {
      title: row.title,
      sourceUrl: row.source_url,
      dmText: row.dm_text,
      dmButtons: row.dm_buttons,
      channelMessageId: row.channel_message_id,
      dmMessageId: row.dm_message_id,
      dmPending: true,
      ...(row.metadata || {}),
    },
  }));
}

async function pendingChannelPosts() {
  if (cfg.dryRun) return [];
  const { data, error } = await getSupabaseClient()
    .from('seen_listings')
    .select('key,title,source_url,channel_message_id,metadata')
    .eq('status', 'channel-posting')
    .like('key', 'u:%')
    .order('updated_at', { ascending: true });
  requireNoError(error, 'pending channel-delivery lookup');
  return (data || []).map((row) => ({
    key: row.key,
    entry: {
      title: row.title,
      sourceUrl: row.source_url,
      channelMessageId: row.channel_message_id,
      ...(row.metadata || {}),
    },
  }));
}

async function acquireAutomationLock(owner, name = 'job-automation', leaseSeconds = 1800) {
  const client = getSupabaseClient();
  const { data, error } = name === 'job-automation'
    ? await client.rpc('acquire_automation_lock', { p_owner: owner, p_lease_seconds: leaseSeconds })
    : await client.rpc('acquire_named_automation_lock', { p_name: name, p_owner: owner, p_lease_seconds: leaseSeconds });
  requireNoError(error, 'automation lock acquisition');
  return data === true;
}

async function releaseAutomationLock(owner, name = 'job-automation') {
  const client = getSupabaseClient();
  const { error } = name === 'job-automation'
    ? await client.rpc('release_automation_lock', { p_owner: owner })
    : await client.rpc('release_named_automation_lock', { p_name: name, p_owner: owner });
  requireNoError(error, 'automation lock release');
}

async function claimDelivery(key, owner, leaseSeconds = 1800) {
  const { data, error } = await getSupabaseClient()
    .rpc('claim_delivery', { p_key: key, p_owner: owner, p_lease_seconds: leaseSeconds });
  requireNoError(error, 'delivery claim acquisition');
  return data === true;
}

async function releaseDelivery(key, owner) {
  const { error } = await getSupabaseClient()
    .rpc('release_delivery', { p_key: key, p_owner: owner });
  requireNoError(error, 'delivery claim release');
}

module.exports = {
  has,
  get,
  hasMany,
  mark,
  pendingDirectMessages,
  pendingChannelPosts,
  acquireAutomationLock,
  releaseAutomationLock,
  claimDelivery,
  releaseDelivery,
};
