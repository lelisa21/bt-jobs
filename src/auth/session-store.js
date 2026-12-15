import supabaseModule from '../integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;

async function userByEmail(email) {
  const { data, error } = await getSupabaseClient().from('admin_users')
    .select('id,email,password_hash,role').eq('email', email).maybeSingle();
  requireNoError(error, 'admin user lookup');
  return data;
}

async function insertUser(row) {
  const { data, error } = await getSupabaseClient().from('admin_users').insert(row)
    .select('id,email,role').single();
  requireNoError(error, 'admin user seed');
  return data;
}

async function getLoginAttempt(email, ipHash) {
  const { data, error } = await getSupabaseClient().from('login_attempts').select('*')
    .eq('email', email).eq('ip_hash', ipHash).maybeSingle();
  requireNoError(error, 'login attempt lookup');
  return data;
}

async function saveLoginAttempt(row) {
  const { error } = await getSupabaseClient().from('login_attempts').upsert(row, { onConflict: 'email,ip_hash' });
  requireNoError(error, 'login attempt save');
}

async function clearLoginAttempt(email, ipHash) {
  const { error } = await getSupabaseClient().from('login_attempts').delete().eq('email', email).eq('ip_hash', ipHash);
  requireNoError(error, 'login attempt reset');
}

async function createSession(row) {
  const { error } = await getSupabaseClient().from('admin_sessions').insert(row);
  requireNoError(error, 'admin session create');
}

async function findSession(tokenHash) {
  const { data, error } = await getSupabaseClient().from('admin_sessions')
    .select('token_hash,csrf_token,expires_at,admin_users(id,email,role)')
    .eq('token_hash', tokenHash).gt('expires_at', new Date().toISOString()).maybeSingle();
  requireNoError(error, 'admin session lookup');
  return data;
}

async function touchSession(tokenHash) {
  const { error } = await getSupabaseClient().from('admin_sessions').update({ last_seen_at: new Date().toISOString() }).eq('token_hash', tokenHash);
  requireNoError(error, 'admin session touch');
}

async function revokeSession(tokenHash) {
  const { error } = await getSupabaseClient().from('admin_sessions').delete().eq('token_hash', tokenHash);
  requireNoError(error, 'admin session revoke');
}

async function listSessionsForUser(userId) {
  const { data, error } = await getSupabaseClient().from('admin_sessions').select('token_hash')
    .eq('admin_user_id', userId).gt('expires_at', new Date().toISOString());
  requireNoError(error, 'admin session list');
  return data || [];
}

export default { userByEmail, insertUser, getLoginAttempt, saveLoginAttempt, clearLoginAttempt, createSession, findSession, touchSession, revokeSession, listSessionsForUser };
