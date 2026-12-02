const { getSupabaseClient, requireNoError } = require('../integrations/supabase');

async function get(key, fallback = null) {
  const { data, error } = await getSupabaseClient().from('settings').select('value').eq('key', key).maybeSingle();
  requireNoError(error, 'setting lookup');
  return data ? data.value : fallback;
}

async function set(key, value) {
  const { error } = await getSupabaseClient().from('settings').upsert({
    key,
    value,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'key' });
  requireNoError(error, 'setting save');
}

module.exports = { get, set };
