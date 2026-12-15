import { pathToFileURL } from 'node:url';
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import cfg from '../src/config.js';
import supabaseModule from '../src/integrations/supabase.js';
const { getSupabaseClient, requireNoError } = supabaseModule;
import sourceStore from '../src/storage/source-store.js';

function selectedSourceName(args) {
  if (!args.length) return null;
  if (args.length !== 2 || args[0] !== '--name' || !args[1].trim()) {
    throw new Error('Usage: npm run sync:sources -- [--name <source-name>]');
  }
  return args[1].trim();
}

function stableJson(value) {
  if (Array.isArray(value)) return value.map(stableJson);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableJson(value[key])]));
}

function sameJson(left, right) {
  return JSON.stringify(stableJson(left)) === JSON.stringify(stableJson(right));
}

function buildSourceRow(definition, existing, now = new Date()) {
  const config = { ...(definition.config || {}) };
  for (const key of ['linkSelector', 'linkPattern', 'contentSelector', 'cardSelector', 'titleSelector', 'fieldSelectors', 'headers', 'allowExternal', 'resolve_application_links', 'resolve_original_source', 'freshness_hours', 'publication_window', 'classification_threshold', 'itemsPath', 'urlPath', 'titlePath', 'textPath', 'publishedAtPath', 'applyUrlPath', 'maxItemsPerRun', 'min_request_delay_ms']) {
    if (definition[key] !== undefined) config[key] = definition[key];
  }
  const row = {
    type: definition.type || 'html',
    url: definition.url,
    enabled: definition.enabled !== false,
    categories: definition.categories || ['job'],
    interval_minutes: Number(definition.interval_minutes) || 60,
    max_items_per_run: Number(definition.max_items_per_run) || 25,
    freshness_hours: Number(definition.freshness_hours) || 72,
    config,
    respect_robots: definition.respect_robots !== false,
  };
  if (!row.enabled) {
    row.status = 'disabled';
    row.next_run_at = null;
    row.consecutive_failures = 0;
    row.last_error = null;
  } else {
    const changed = !existing ||
      existing.enabled === false ||
      existing.status === 'disabled' ||
      !existing.next_run_at ||
      existing.type !== row.type ||
      existing.url !== row.url ||
      existing.interval_minutes !== row.interval_minutes ||
      existing.max_items_per_run !== row.max_items_per_run ||
      existing.freshness_hours !== row.freshness_hours ||
      !sameJson(existing.categories || [], row.categories) ||
      existing.respect_robots !== row.respect_robots ||
      !sameJson(existing.config || {}, row.config);
    if (changed) {
      row.status = 'unknown';
      row.next_run_at = now.toISOString();
      if (existing) {
        row.consecutive_failures = 0;
        row.last_error = null;
      }
    }
  }
  return row;
}

async function sync() {
  cfg.validate({ needDatabase: true, needTelegram: false, needGemini: false, needAdmin: false });
  const name = selectedSourceName(process.argv.slice(2));
  const definitions = JSON.parse(fs.readFileSync(cfg.sourcesFile, 'utf8'));
  if (!Array.isArray(definitions)) throw new Error('sources.json must contain an array.');
  const selected = name ? definitions.filter((definition) => definition.name === name) : definitions;
  if (!selected.length) throw new Error(`Source "${name}" was not found in sources.json.`);
  if (!name) await sourceStore.seedFromFile(cfg.sourcesFile);
  const client = getSupabaseClient();
  let updated = 0;
  for (const definition of selected) {
    const { data: existing, error: lookupError } = await client.from('sources')
      .select('id,type,url,enabled,categories,interval_minutes,max_items_per_run,freshness_hours,config,respect_robots,next_run_at,status')
      .eq('name', definition.name).maybeSingle();
    requireNoError(lookupError, `source lookup (${definition.name})`);
    const row = buildSourceRow(definition, existing);
    if (existing) {
      const { data, error } = await client.from('sources').update(row).eq('id', existing.id).select('id');
      requireNoError(error, `source config sync (${definition.name})`);
      if (data && data.length) updated++;
    } else if (name) {
      await sourceStore.create({ ...definition, ...row });
      updated++;
    }
  }
  process.stdout.write(`Synchronized configuration for ${updated} ${name ? `source (${name})` : 'source(s)'} from ${path.basename(cfg.sourcesFile)}; unchanged source health and schedules were preserved.\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  sync().catch((error) => {
    process.stderr.write(`Source configuration sync failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}

export default { buildSourceRow, sync, selectedSourceName, sameJson };
