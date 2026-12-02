const { listItems, fetchDetail } = require('./scraper');
const { extractRuleBasedJob } = require('../jobs/rule-based-extractor');

async function testSource(source, maxItems = 5) {
  const items = await listItems({ ...source, respect_robots: source.respect_robots !== false });
  if (items.unchanged) return { unchanged: true, listed: 0, previews: [] };
  const previews = [];
  for (const item of items.slice(0, Math.max(1, Math.min(Number(maxItems) || 5, 10)))) {
    const detail = await fetchDetail(source, item);
    const job = extractRuleBasedJob(detail);
    previews.push({
      url: detail.url,
      title: detail.title,
      extracted: Boolean(job),
      rejectionReason: job ? null : 'The deterministic job extractor did not recognize a complete technology job.',
      preview: job ? { title: job.title, company: job.company, location: job.location, deadline: job.deadline, apply: job.apply } : null,
    });
  }
  return { unchanged: false, listed: items.length, previews };
}

module.exports = { testSource };
