import supabaseModule from '../integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;

function fromRow(row) {
  return {
    at: row.at,
    trigger: row.trigger,
    status: row.status,
    title: row.title,
    company: row.company,
    sourceUrl: row.source_url,
    messageId: row.message_id,
    channelMessageId: row.channel_message_id,
    dmMessageId: row.dm_message_id,
    dmStatus: row.dm_status,
    channelId: row.channel_id,
    dmMessageIds: row.dm_message_ids || [],
    telegramMessageIds: row.telegram_message_ids || [],
  };
}

async function append(entry) {
  const row = {
    trigger: entry.trigger || null,
    status: entry.status,
    title: entry.title,
    company: entry.company || null,
    source_url: entry.sourceUrl || null,
    message_id: entry.messageId || null,
    channel_message_id: entry.channelMessageId || null,
    dm_message_id: entry.dmMessageId || null,
    dm_status: entry.dmStatus || null,
    channel_id: entry.channelId || null,
    dm_message_ids: entry.dmMessageIds || (entry.dmMessageId ? [entry.dmMessageId] : []),
    telegram_message_ids: entry.telegramMessageIds || (entry.channelMessageId ? [entry.channelMessageId] : []),
  };
  const { data, error } = await getSupabaseClient()
    .from('publish_logs')
    .insert(row)
    .select('at,trigger,status,title,company,source_url,message_id,channel_message_id,dm_message_id,dm_status,channel_id,dm_message_ids,telegram_message_ids')
    .single();
  requireNoError(error, 'publish audit log save');
  return fromRow(data);
}

async function recent(limit = 100) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  const { data, error } = await getSupabaseClient()
    .from('publish_logs')
    .select('at,trigger,status,title,company,source_url,message_id,channel_message_id,dm_message_id,dm_status,channel_id,dm_message_ids,telegram_message_ids')
    .order('at', { ascending: false })
    .limit(safeLimit);
  requireNoError(error, 'publish audit log read');
  return (data || []).map(fromRow);
}

export default { append, recent };
