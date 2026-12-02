require('dotenv').config();
const fs = require('fs');
const path = require('path');
const cfg = require('../src/config');
const { getSupabaseClient, requireNoError } = require('../src/integrations/supabase');
const sourceStore = require('../src/storage/source-store');

async function sync() {
  cfg.validate({ needDatabase: true, needTelegram: false, needGemini: false, needAdmin: false });
  await sourceStore.seedFromFile(cfg.sourcesFile);
  const definitions = JSON.parse(fs.readFileSync(cfg.sourcesFile, 'utf8'));
  const client = getSupabaseClient();
  let updated = 0;
  for (const definition of definitions) {
    const config = { ...(definition.config || {}) };
    for (const key of ['linkSelector', 'linkPattern', 'contentSelector', 'cardSelector', 'titleSelector', 'fieldSelectors', 'headers', 'allowExternal', 'resolve_application_links', 'freshness_hours', 'classification_threshold', 'itemsPath', 'urlPath', 'titlePath', 'textPath', 'publishedAtPath', 'applyUrlPath', 'maxItemsPerRun', 'min_request_delay_ms']) {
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
  }
  process.stdout.write(`Synchronized configuration for ${updated} source(s) from ${path.basename(cfg.sourcesFile)}; health and schedule history were preserved.\n`);
}

sync().catch((error) => {
  process.stderr.write(`Source configuration sync failed: ${error.message}\n`);
  process.exitCode = 1;
});
