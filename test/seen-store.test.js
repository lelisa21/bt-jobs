import test from 'node:test';
import assert from 'node:assert/strict';

import cfg from '../src/config.js';
cfg.dryRun = false;
cfg.supabaseConfigured = true;

const rows = [
  { key: 'old', status: 'not-published-today' },
  { key: 'undated', status: 'missing-published-date' },
  { key: 'candidate', status: 'candidate-discovered' },
];
import supabase from '../src/integrations/supabase.js';
supabase.getSupabaseClient = () => ({
  from: () => ({
    select: () => ({
      in: async (_column, keys) => ({ data: rows.filter(({ key }) => keys.includes(key)), error: null }),
    }),
  }),
});

const seenStore = (await import('../src/storage/seen-store.js')).default;

test('date-rejected and undated entries stay handled while interrupted candidates can retry', async () => {
  const seen = await seenStore.hasMany(['old', 'undated', 'candidate']);
  assert.deepEqual([...seen].sort(), ['old', 'undated']);
});
