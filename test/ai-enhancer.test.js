const test = require('node:test');
const assert = require('node:assert/strict');
const cfg = require('../src/config');
const aiEnhancer = require('../src/jobs/ai-enhancer');
const aiBudget = require('../src/storage/ai-budget-store');
const { mergeMissingFields } = aiEnhancer;

test('AI fills blank descriptive fields only and cannot alter rule decisions or application contacts', () => {
  const rules = {
    title: 'Software Developer',
    is_relevant: true,
    reason: 'Rule classifier accepted this technology role.',
    company: null,
    experience: null,
    overview: 'Rule overview from source.',
    requirements: ['A computer science degree'],
    apply: { url: 'https://employer.example/apply', emails: ['jobs@employer.example'] },
  };
  const ai = {
    title: 'Unrelated title',
    is_relevant: false,
    reason: 'AI rejection',
    category: 'scholarship',
    company: 'Example Tech',
    experience: '3 years',
    overview: 'Replacement overview',
    requirements: ['Invented requirement'],
    apply: { url: 'https://attacker.example', emails: ['steal@example.com'] },
  };

  assert.deepEqual(mergeMissingFields(rules, ai), {
    ...rules,
    experience: '3 years',
  });
});

test('AI circuit breaker pauses providers after three failures', async () => {
  const previous = { dryRun: cfg.dryRun, supabaseConfigured: cfg.supabaseConfigured };
  cfg.dryRun = true;
  cfg.supabaseConfigured = false;
  aiEnhancer.resetForTests();
  let calls = 0;
  const providers = [{ name: 'fixture', async enhance() { calls++; throw new Error('provider down'); } }];
  try {
    for (let i = 0; i < 3; i++) await aiEnhancer.enhance({ title: 'Role' }, 'source text', { enabled: true, providers });
    await aiEnhancer.enhance({ title: 'Role' }, 'source text', { enabled: true, providers });
    assert.equal(calls, 3);
  } finally {
    aiEnhancer.resetForTests();
    Object.assign(cfg, previous);
  }
});

test('local AI daily budget refuses requests above its limit', () => {
  aiBudget.resetForTests();
  const date = new Date('2026-12-02T08:00:00.000Z');
  assert.equal(aiBudget.claimLocalDailyCall(2, date), true);
  assert.equal(aiBudget.claimLocalDailyCall(2, date), true);
  assert.equal(aiBudget.claimLocalDailyCall(2, date), false);
  aiBudget.resetForTests();
});
