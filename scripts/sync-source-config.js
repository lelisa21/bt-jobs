require('dotenv').config();
const fs = require('fs');
const path = require('path');
const cfg = require('../src/config');
const { getSupabaseClient, requireNoError } = require('../src/integrations/supabase');
const sourceStore = require('../src/storage/source-store');

function selectedSourceName(args) {
  if (!args.length) return null;
  if (args.length !== 2 || args[0] !== '--name' || !args[1].trim()) {
    throw new Error('Usage: npm run sync:sources -- [--name <source-name>]');
  }
  return args[1].trim();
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
    const { data, error } = await client.from('sources').update(row).eq('name', definition.name).select('id');
    requireNoError(error, `source config sync (${definition.name})`);
    if (data && data.length) updated++;
    else if (name) {
      await sourceStore.create({ ...definition, ...row });
      updated++;
    }
  }
  process.stdout.write(`Synchronized configuration for ${updated} ${name ? `source (${name})` : 'source(s)'} from ${path.basename(cfg.sourcesFile)}; health and schedule history were preserved.\n`);
}

sync().catch((error) => {
  process.stderr.write(`Source configuration sync failed: ${error.message}\n`);
  process.exitCode = 1;
});
