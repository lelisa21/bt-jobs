import supabaseModule from '../integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;
import opportunityStore from './opportunity-store.js';
import crypto from 'crypto';

async function ensureConfiguredChannel(cfg) {
  if (!cfg.postingEnabled || !cfg.channelId) return null;
  const client = getSupabaseClient();
  const { data: existing, error: lookupError } = await client.from('channels').select('id')
    .eq('telegram_chat_id', String(cfg.channelId)).maybeSingle();
  requireNoError(lookupError, 'configured channel lookup');
  if (existing) return existing.id;
  const row = {
    name: `telegram-${crypto.createHash('sha1').update(String(cfg.channelId)).digest('hex').slice(0, 10)}`,
    telegram_chat_id: String(cfg.channelId),
    handle: cfg.channelHandle || null,
    categories: ['job', 'internship', 'scholarship', 'hackathon', 'event', 'opensource'],
    enabled: true,
    max_posts_per_hour: 6,
  };
  const { data, error } = await client.from('channels').upsert(row, { onConflict: 'telegram_chat_id', ignoreDuplicates: true }).select('id').maybeSingle();
  requireNoError(error, 'configured channel seed');
  if (data) return data.id;
  const { data: raced, error: racedError } = await client.from('channels').select('id')
    .eq('telegram_chat_id', String(cfg.channelId)).single();
  requireNoError(racedError, 'configured channel recheck');
  return raced.id;
}

async function enqueueOpportunity(opportunityId, category, preferredChannelId = null, scheduledFor = null) {
  const client = getSupabaseClient();
  let query = client.from('channels').select('id,categories').eq('enabled', true);
  if (preferredChannelId) query = query.eq('id', preferredChannelId);
  const { data: channels, error } = await query;
  requireNoError(error, 'publish channel routing');
  const targets = (channels || []).filter((channel) => !channel.categories || !channel.categories.length || channel.categories.includes(category));
  if (!targets.length) return { enqueued: 0, reason: 'No enabled channel is configured for this category' };
  const rows = targets.map((channel) => ({ opportunity_id: opportunityId, channel_id: channel.id, scheduled_for: scheduledFor }));
  const { data: inserted, error: insertError } = await client.from('publish_queue')
    .upsert(rows, { onConflict: 'opportunity_id,channel_id', ignoreDuplicates: true }).select('id');
  requireNoError(insertError, 'publish queue enqueue');
  await opportunityStore.updateStatus(opportunityId, 'queued');
  return { enqueued: (inserted || []).length, channelCount: targets.length };
}

async function claimDue() {
  const { data, error } = await getSupabaseClient().rpc('claim_due_publish_queue');
  requireNoError(error, 'publish queue claim');
  return data || null;
}

async function update(id, values) {
  const { error } = await getSupabaseClient().from('publish_queue').update({ ...values, updated_at: new Date().toISOString() }).eq('id', id);
  requireNoError(error, 'publish queue update');
}

export default { ensureConfiguredChannel, enqueueOpportunity, claimDue, update };
