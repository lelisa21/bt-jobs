import classifierModule from '../src/classify/classifier.js';
const { classifyOpportunity } = classifierModule;
import telegramPostModule from '../src/presentation/telegram-post.js';
const { buildOpportunityPost } = telegramPostModule;

const count = 500;
const start = Date.now();
const fixtures = Array.from({ length: count }, (_, index) => ({
  title: `Software Developer ${index + 1}`,
  company: `Example Technology ${index % 40}`,
  overview: 'Build web applications with JavaScript, React, Node.js, and cloud services.',
  responsibilities: ['Develop software', 'Review code', 'Support production systems'],
  requirements: ['Computer science degree', 'Three years of experience'],
  apply: { url: `https://example.test/jobs/${index + 1}` },
  source_url: `https://example.test/jobs/${index + 1}`,
}));

let accepted = 0;
for (const item of fixtures) {
  const result = classifyOpportunity(item.title, item.overview);
  if (result.accepted) accepted++;
  buildOpportunityPost('job', item, { url: item.source_url, source: 'Load test' }, '@BikatTech');
}
const memory = process.memoryUsage();
const rssMb = Math.round(memory.rss / 1024 / 1024);
const budgetMb = Number(process.env.MEMORY_BUDGET_MB) || 512;
const report = {
  fakeItems: count,
  accepted,
  elapsedMs: Date.now() - start,
  rssMb,
  heapUsedMb: Math.round(memory.heapUsed / 1024 / 1024),
  budgetMb,
  withinAlertThreshold: rssMb <= budgetMb * 0.8,
  externalEffects: 'none; fixtures stay in memory and no publisher is called',
};
console.log(JSON.stringify(report, null, 2));
if (!report.withinAlertThreshold) process.exitCode = 1;
