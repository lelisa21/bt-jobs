import supabaseModule from '../integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;

let localDay = '';
let localCalls = 0;

async function claimDailyCall(limit = 50, now = new Date()) {
  const safeLimit = Math.max(1, Math.floor(Number(limit) || 50));
  const { data, error } = await getSupabaseClient().rpc('claim_daily_ai_call', { p_limit: safeLimit });
  requireNoError(error, 'AI daily budget claim');
  return data === true;
}

function claimLocalDailyCall(limit = 50, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  if (day !== localDay) { localDay = day; localCalls = 0; }
  if (localCalls >= Math.max(1, Math.floor(Number(limit) || 50))) return false;
  localCalls++;
  return true;
}

function resetForTests() { localDay = ''; localCalls = 0; }

export default { claimDailyCall, claimLocalDailyCall, resetForTests };
