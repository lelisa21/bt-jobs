require('dotenv').config();

const providers = [
  { enabled: process.env.GEMINI_ENABLED === 'true', key: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL, name: 'Gemini' },
  { enabled: process.env.GROQ_ENABLED === 'true', key: process.env.GROQ_API_KEY, model: process.env.GROQ_MODEL, name: 'Groq' },
  { enabled: process.env.OPENROUTER_ENABLED === 'true', key: process.env.OPENROUTER_API_KEY, model: process.env.OPENROUTER_MODEL, name: 'OpenRouter' },
];
const modelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const errors = [];
for (const provider of providers) {
  if (provider.model && !modelPattern.test(provider.model)) errors.push(`${provider.name} model identifier contains unsupported characters.`);
  if (provider.enabled && !provider.key) errors.push(`${provider.name} is enabled but its API key is missing.`);
  if (provider.enabled && !provider.model) errors.push(`${provider.name} is enabled but its model is not configured.`);
}
if (errors.length) {
  process.stderr.write(`${errors.join('\n')}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write('Optional AI provider flags and model identifiers are valid.\n');
}

async function verifyRemoteModels() {
  for (const provider of providers.filter((item) => item.enabled)) {
    const gemini = provider.name === 'Gemini';
    const groq = provider.name === 'Groq';
    const response = await fetch(
      gemini
        ? 'https://generativelanguage.googleapis.com/v1beta/models'
        : groq
          ? 'https://api.groq.com/openai/v1/models'
          : 'https://openrouter.ai/api/v1/models',
      {
        headers: gemini ? { 'x-goog-api-key': provider.key } : { Authorization: `Bearer ${provider.key}` },
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) throw new Error(`${provider.name} model verification failed (HTTP ${response.status}); credential values are not logged.`);
    const body = await response.json();
    const models = gemini
      ? (body.models || []).map((model) => String(model.name || '').replace(/^models\//, ''))
      : (body.data || []).map((model) => model.id);
    const routerAlias = provider.name === 'OpenRouter' && provider.model === 'openrouter/free';
    if (!models.includes(provider.model) && !routerAlias) throw new Error(`${provider.name} model '${provider.model}' is not available to this configured account.`);
    process.stdout.write(`${provider.name} model identifier verified.\n`);
  }
}

if (process.argv.includes('--remote') && errors.length === 0) {
  verifyRemoteModels().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
