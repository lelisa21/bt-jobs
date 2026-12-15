import test from 'node:test';
import assert from 'node:assert/strict';
import syncSourceConfigModule from '../scripts/sync-source-config.js';
const { buildSourceRow } = syncSourceConfigModule;

const now = new Date('2026-12-12T08:00:00.000Z');

test('newly enabled sources are scheduled immediately and reset stale health', () => {
  const row = buildSourceRow(
    { name: 'afriwork', type: 'afriwork', url: 'https://afriworket.com/jobs', enabled: true },
    {
      id: 'source-id',
      type: 'html',
      url: 'https://afriwork.app/jobs',
      enabled: false,
      status: 'disabled',
      next_run_at: null,
      consecutive_failures: 4,
      last_error: 'old error',
    },
    now,
  );

  assert.equal(row.enabled, true);
  assert.equal(row.status, 'unknown');
  assert.equal(row.next_run_at, now.toISOString());
  assert.equal(row.consecutive_failures, 0);
  assert.equal(row.last_error, null);
});

test('unchanged enabled sources preserve their health and schedule', () => {
  const existing = {
    type: 'html',
    url: 'https://jobs.example/jobs',
    enabled: true,
    categories: ['job'],
    interval_minutes: 60,
    max_items_per_run: 25,
    freshness_hours: 72,
    config: { filters: { technology: true, location: 'Ethiopia' } },
    respect_robots: true,
    next_run_at: '2026-12-12T09:00:00.000Z',
    status: 'healthy',
    consecutive_failures: 0,
    last_error: null,
  };
  const row = buildSourceRow(
    {
      name: 'example',
      url: existing.url,
      enabled: true,
      config: { filters: { location: 'Ethiopia', technology: true } },
    },
    existing,
    now,
  );

  assert.equal(row.status, undefined);
  assert.equal(row.next_run_at, undefined);
});

test('disabled source definitions stop scheduling existing rows', () => {
  const row = buildSourceRow(
    { name: 'geezjobs', url: 'https://geezjobs.com/search-jobs', enabled: false },
    {
      enabled: true,
      next_run_at: '2026-12-12T09:00:00.000Z',
      consecutive_failures: 3,
      last_error: 'old error',
    },
    now,
  );

  assert.equal(row.enabled, false);
  assert.equal(row.status, 'disabled');
  assert.equal(row.next_run_at, null);
  assert.equal(row.consecutive_failures, 0);
  assert.equal(row.last_error, null);
});
