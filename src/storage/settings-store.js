import supabaseModule from '../integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;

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

export default { get, set };
