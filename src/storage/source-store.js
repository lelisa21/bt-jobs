import fs from 'fs';
import supabaseModule from '../integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;
import sourceHealthModule from './source-health.js';
const { evaluateSourceHealth } = sourceHealthModule;

const CONFIG_FIELDS = ['linkSelector', 'linkPattern', 'contentSelector', 'cardSelector', 'titleSelector', 'fieldSelectors', 'headers', 'allowExternal', 'resolve_application_links', 'resolve_original_source', 'freshness_hours', 'publication_window', 'classification_threshold', 'itemsPath', 'urlPath', 'titlePath', 'textPath', 'publishedAtPath', 'applyUrlPath', 'maxItemsPerRun', 'min_request_delay_ms'];
const COLUMNS = 'id,name,type,url,enabled,categories,channel_id,interval_minutes,max_items_per_run,freshness_hours,config,respect_robots,last_run_at,last_success_at,next_run_at,consecutive_failures,last_error,status';

function toSource(row) {
  return {
    id: row.id,
    sourceId: row.id,
    name: row.name,
    type: row.type,
    url: row.url,
    enabled: row.enabled,
    categories: row.categories || ['job'],
    channel_id: row.channel_id,
    interval_minutes: row.interval_minutes,
    max_items_per_run: row.max_items_per_run,
    freshness_hours: row.freshness_hours,
    respect_robots: row.respect_robots,
    last_run_at: row.last_run_at,
    last_success_at: row.last_success_at,
    next_run_at: row.next_run_at,
    consecutive_failures: row.consecutive_failures,
    last_error: row.last_error,
    status: row.status,
    ...(row.config || {}),
    config: row.config || {},
  };
}

function fromInput(input) {
  const config = { ...(input.config || {}) };
  for (const field of CONFIG_FIELDS) if (input[field] !== undefined) config[field] = input[field];
  return {
    name: String(input.name || '').trim(),
    type: input.type || 'html',
    url: String(input.url || '').trim(),
    enabled: input.enabled !== false,
    categories: Array.isArray(input.categories) && input.categories.length ? input.categories : ['job'],
    channel_id: input.channel_id || null,
    interval_minutes: Number(input.interval_minutes) || 60,
    max_items_per_run: Math.min(30, Number(input.max_items_per_run || input.maxItemsPerRun) || 25),
    freshness_hours: Number(input.freshness_hours) || 72,
    config,
    respect_robots: input.respect_robots !== false,
    next_run_at: input.enabled === false ? null : input.next_run_at || new Date().toISOString(),
    status: input.enabled === false ? 'disabled' : input.status || 'unknown',
  };
}

async function listEnabled() {
  const { data, error } = await getSupabaseClient().from('sources')
    .select(COLUMNS).eq('enabled', true).order('name');
  requireNoError(error, 'enabled source list');
  return (data || []).map(toSource);
}

async function listAll() {
  const { data, error } = await getSupabaseClient().from('sources')
    .select(COLUMNS).order('name');
  requireNoError(error, 'source list');
  return (data || []).map(toSource);
}

async function listDue(now = new Date(), limit = 5) {
  const { data, error } = await getSupabaseClient().from('sources')
    .select(COLUMNS).eq('enabled', true).lte('next_run_at', now.toISOString())
    .order('next_run_at', { ascending: true }).limit(Math.max(1, Math.min(Number(limit) || 5, 25)));
  requireNoError(error, 'due source list');
  return (data || []).map(toSource);
}

async function get(id) {
  const { data, error } = await getSupabaseClient().from('sources')
    .select(COLUMNS).eq('id', id).maybeSingle();
  requireNoError(error, 'source lookup');
  return data ? toSource(data) : null;
}

async function create(input) {
  const row = fromInput(input);
  if (!row.name || !row.url) throw new Error('Source name and URL are required');
  const { data, error } = await getSupabaseClient().from('sources').insert(row).select(COLUMNS).single();
  requireNoError(error, 'source create');
  return toSource(data);
}

async function update(id, input) {
  const existing = await get(id);
  if (!existing) throw new Error(`Source ${id} does not exist`);
  const row = fromInput({ ...existing, ...input, config: { ...existing.config, ...(input.config || {}) } });
  const { data, error } = await getSupabaseClient().from('sources').update(row)
    .eq('id', id).select(COLUMNS).single();
  requireNoError(error, 'source update');
  return toSource(data);
}

async function remove(id) {
  const { error } = await getSupabaseClient().from('sources').delete().eq('id', id);
  requireNoError(error, 'source delete');
}

async function seedFromFile(filename) {
  const definitions = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (!Array.isArray(definitions)) throw new Error('sources.json must contain an array');
  let inserted = 0;
  for (const definition of definitions) {
    const row = fromInput({
      ...definition,
      categories: definition.categories || ['job'],
      interval_minutes: definition.interval_minutes || 60,
      max_items_per_run: Math.min(30, Number(definition.max_items_per_run) || 25),
      freshness_hours: definition.freshness_hours || 72,
    });
    const { data: existing, error: lookupError } = await getSupabaseClient().from('sources').select('id').eq('name', row.name).maybeSingle();
    requireNoError(lookupError, 'seeded source lookup');
    if (existing) continue;
    const { error } = await getSupabaseClient().from('sources').insert(row);
    if (error && error.code === '23505') continue;
    requireNoError(error, 'source seed');
    inserted++;
  }
  return { inserted, total: definitions.length };
}

async function recordRunResult(id, stats, now = new Date()) {
  const source = await get(id);
  if (!source) throw new Error(`Source ${id} no longer exists`);
  const previousStatus = source.status;
  const health = evaluateSourceHealth(source, stats);
  const jitter = Math.floor(source.interval_minutes * 60_000 * (0.9 + Math.random() * 0.2));
  const nextRun = new Date(now.getTime() + jitter).toISOString();
  const updateRow = {
    last_run_at: now.toISOString(),
    next_run_at: nextRun,
    consecutive_failures: health.failures,
    last_error: health.error,
    status: health.status,
    ...(!health.failed && health.hasListings ? { last_success_at: now.toISOString() } : {}),
  };
  const { data, error } = await getSupabaseClient().from('sources').update(updateRow).eq('id', id).select(COLUMNS).single();
  requireNoError(error, 'source health update');
  return { source: toSource(data), previousStatus, changed: previousStatus !== health.status, failed: health.failed, nextRun };
}

async function markDueNow(id) {
  const { error } = await getSupabaseClient().from('sources')
    .update({ next_run_at: new Date().toISOString() }).eq('id', id);
  requireNoError(error, 'source schedule update');
}

export default { toSource, listEnabled, listAll, listDue, get, create, update, remove, seedFromFile, recordRunResult, markDueNow };
