import scraperModule from './scraper.js';
const { listItems, fetchDetail } = scraperModule;
import ruleBasedExtractorModule from '../jobs/rule-based-extractor.js';
const {
  extractRuleBasedJob,
  getRuleBasedJobRejection,
} = ruleBasedExtractorModule;

function omitPhone(value) {
  return String(value || '').replace(/(?<![a-z0-9])\+?\d[\d\s().-]{6,}\d(?![a-z0-9])/gi, (match) => {
    const digits = match.replace(/\D/g, '').length;
    return digits >= 9 && digits <= 15 ? '[phone omitted]' : match;
  });
}

function safeText(value, maxLength = 160) {
  return String(value || '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email omitted]')
    .replace(/[A-Z0-9._%+-]+\s*(?:\[at\]|\(at\)|\s+at\s+)\s*[A-Z0-9.-]+\s*(?:\[dot\]|\(dot\)|\s+dot\s+)\s*[A-Z]{2,}/gi, '[email omitted]')
    .replace(/(?<![a-z0-9])\+?\d[\d\s().-]{6,}\d(?![a-z0-9])/gi, (match) => omitPhone(match))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    url.search = '';
    url.hash = '';
    let path = url.pathname;
    try { path = decodeURIComponent(path); } catch {}
    path = path
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email omitted]')
      .replace(/(?<![a-z0-9])\+?\d[\d\s().-]{6,}\d(?![a-z0-9])/gi, (match) => omitPhone(match));
    url.pathname = path;
    return url.href;
  } catch {
    return null;
  }
}

function safeCandidate(candidate) {
  const match = String(candidate || '').match(/^\s*(.*?)\s*->\s*(https?:\/\/\S+)\s*$/i);
  if (!match) return null;
  const urlValue = safeUrl(match[2].replace(/[),.;\]]+$/, ''));
  if (!urlValue) return null;
  const url = new URL(urlValue);
  return {
    label: safeText(match[1].replace(/^["']|["']$/g, '')) || 'Link',
    host: url.host,
    path: url.pathname,
    url: url.href,
  };
}

function safeSourceResolution(resolution) {
  if (!resolution) return { status: 'not_reported', steps: [] };
  return {
    status: safeText(resolution.status, 40) || 'not_reported',
    steps: (resolution.steps || []).map((step) => ({
      fromUrl: safeUrl(step.fromUrl),
      candidateUrl: safeUrl(step.candidateUrl),
      resolvedUrl: safeUrl(step.resolvedUrl),
      label: safeText(step.label),
      outcome: safeText(step.outcome, 40),
    })),
  };
}

function safeApplyPreview(apply = {}) {
  return {
    method: safeText(apply.method, 40) || 'platform_only',
    url: safeUrl(apply.url),
    hasEmail: Array.isArray(apply.emails) && apply.emails.length > 0,
    hasPhone: Array.isArray(apply.phones) && apply.phones.length > 0,
    emailSubjectPresent: Boolean(apply.email_subject),
    resolvedFrom: safeText(apply.resolved_from),
  };
}

async function testSource(source, maxItems = 5, dependencies = {}) {
  const getItems = dependencies.listItems || listItems;
  const getDetail = dependencies.fetchDetail || fetchDetail;
  const items = await getItems({ ...source, respect_robots: source.respect_robots !== false });
  if (items.unchanged) return { unchanged: true, listed: 0, previews: [] };
  const previews = [];
  for (const item of items.slice(0, Math.max(1, Math.min(Number(maxItems) || 5, 10)))) {
    const detail = await getDetail(source, item, { traceOriginalSource: true });
    const rejection = getRuleBasedJobRejection(detail);
    const job = rejection ? null : extractRuleBasedJob(detail);
    previews.push({
      listedUrl: safeUrl(item.url),
      url: safeUrl(detail.url),
      source: safeText(detail.source || source.name),
      sourceResolution: safeSourceResolution(detail.sourceResolution),
      candidates: (detail.candidates || []).map(safeCandidate).filter(Boolean),
      title: safeText(detail.title),
      titleObserved: typeof detail.titleObserved === 'boolean' ? detail.titleObserved : null,
      extracted: Boolean(job),
      rejectionCode: rejection ? rejection.code : null,
      rejectionReason: rejection ? rejection.message : null,
      preview: job ? {
        title: safeText(job.title),
        company: safeText(job.company),
        location: safeText(job.location),
        deadline: safeText(job.deadline),
        apply: safeApplyPreview(job.apply),
      } : null,
    });
  }
  return { unchanged: false, listed: items.length, previews };
}

export default { testSource };
