const test = require('node:test');
const assert = require('node:assert/strict');
const dotenv = require('dotenv');
dotenv.config = () => ({});

const cfg = require('../src/config');
cfg.dryRun = false;
cfg.supabaseConfigured = true;

const rows = [
  { key: 'old', status: 'not-published-today' },
  { key: 'undated', status: 'missing-published-date' },
  { key: 'candidate', status: 'candidate-discovered' },
];
const supabase = require('../src/integrations/supabase');
supabase.getSupabaseClient = () => ({
  from: () => ({
    select: () => ({
      in: async (_column, keys) => ({ data: rows.filter(({ key }) => keys.includes(key)), error: null }),
    }),
  }),
});

const seenStore = require('../src/storage/seen-store');

test('date-rejected and undated entries stay handled while interrupted candidates can retry', async () => {
  const seen = await seenStore.hasMany(['old', 'undated', 'candidate']);
  assert.deepEqual([...seen].sort(), ['old', 'undated']);
});
