const { createClient } = require('@supabase/supabase-js');
const cfg = require('../config');

let client = null;
let clientUrl = null;
let clientKey = null;

function getSupabaseClient(settings = cfg) {
  if (!settings.supabaseUrl || !settings.supabaseKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) are required for database operations');
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(settings.supabaseUrl);
  } catch {
    throw new Error('SUPABASE_URL must be the HTTPS Supabase project root URL without a REST path; use SUPABASE_DB_URL for PostgreSQL connections');
  }
  if (parsedUrl.protocol !== 'https:' || parsedUrl.pathname !== '/' || parsedUrl.search || parsedUrl.hash) {
    throw new Error('SUPABASE_URL must be the HTTPS Supabase project root URL without a REST path; use SUPABASE_DB_URL for PostgreSQL connections');
  }
  if (!client || clientUrl !== settings.supabaseUrl || clientKey !== settings.supabaseKey) {
    client = createClient(settings.supabaseUrl, settings.supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { 'X-Client-Info': 'bikattech-jobs-server' } },
    });
    clientUrl = settings.supabaseUrl;
    clientKey = settings.supabaseKey;
  }
  return client;
}

function requireNoError(error, operation) {
  if (error) throw new Error(`Supabase ${operation} failed: ${error.message}`, { cause: error });
}

module.exports = { getSupabaseClient, requireNoError };
