import test from 'node:test';
import assert from 'node:assert/strict';
import sourceHealthModule from '../src/storage/source-health.js';
const { evaluateSourceHealth } = sourceHealthModule;

const source = (overrides = {}) => ({ enabled: true, consecutive_failures: 0, last_success_at: null, ...overrides });

test('source becomes healthy after finding listings and failures degrade then take it down', () => {
  assert.equal(evaluateSourceHealth(source(), { listed: 3, errors: [] }).status, 'healthy');
  assert.equal(evaluateSourceHealth(source({ consecutive_failures: 1 }), { listed: 0, errors: ['timeout'] }).status, 'degraded');
  assert.equal(evaluateSourceHealth(source({ consecutive_failures: 4 }), { listed: 0, errors: ['timeout'] }).status, 'down');
});

test('repeated empty results degrade a source; success recovers it', () => {
  const known = source({ last_success_at: '2026-01-01T00:00:00.000Z' });
  assert.equal(evaluateSourceHealth(known, { listed: 0, errors: [] }).status, 'unknown');
  assert.equal(evaluateSourceHealth(source({ ...known, consecutive_failures: 1 }), { listed: 0, errors: [] }).status, 'degraded');
  assert.equal(evaluateSourceHealth(source({ status: 'down', consecutive_failures: 5 }), { listed: 1, errors: [] }).status, 'healthy');
});
