import test from 'node:test';
import assert from 'node:assert/strict';
import retryPolicyModule from '../src/jobs/retry-policy.js';
const { RETRY_DELAYS_MS, retryAt } = retryPolicyModule;

test('publish retry schedule is 1m, 5m, 30m, then 2h', () => {
  const now = new Date('2026-12-02T00:00:00.000Z');
  assert.deepEqual([1, 2, 3, 4].map((attempt) => retryAt(attempt, now).getTime() - now.getTime()), RETRY_DELAYS_MS);
});
