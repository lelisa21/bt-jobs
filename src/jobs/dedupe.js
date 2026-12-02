const crypto = require('crypto');

function normalize(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLocaleLowerCase('en')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function canonicalizeUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  url.hash = '';
  url.hostname = url.hostname.replace(/^www\./i, '').toLowerCase();
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key) || /^(?:ref|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  url.pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
  return url.toString().replace(/\/(?=\?)/, '').replace(/\/$/, '');
}

function urlHost(value) {
  try { return new URL(value).hostname.replace(/^www\./i, '').toLowerCase(); } catch { return ''; }
}

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function createJobDedupeKey({ title, company, location, applyUrl, sourceUrl }) {
  const normalizedTitle = normalize(title);
  if (!normalizedTitle) throw new Error('A title is required to create a dedupe key');
  const entity = normalize(company) || urlHost(applyUrl) || urlHost(sourceUrl);
  const normalizedLocation = normalize(location);
  return hash(`job|${normalizedTitle}|${entity}|${normalizedLocation}`);
}

function contentHash(value) {
  return hash(normalize(value));
}

function jaccard(left, right) {
  const a = new Set(left);
  const b = new Set(right);
  if (!a.size && !b.size) return 1;
  let overlap = 0;
  for (const token of a) if (b.has(token)) overlap++;
  return overlap / (a.size + b.size - overlap);
}

function shingles(value, size = 3) {
  const words = normalize(value).split(/\s+/).filter(Boolean);
  if (words.length < size) return words;
  const out = [];
  for (let i = 0; i <= words.length - size; i++) out.push(words.slice(i, i + size).join(' '));
  return out;
}

function isSimilarJob(current, existing) {
  const oldData = existing.data || {};
  const currentCompany = normalize(current.company);
  const existingCompany = normalize(oldData.company);
  if (currentCompany && existingCompany && currentCompany !== existingCompany) return false;
  const currentLocation = normalize(current.location);
  const existingLocation = normalize(oldData.location);
  if (currentLocation && existingLocation && currentLocation !== existingLocation) return false;
  if (!currentCompany || !existingCompany) {
    const currentHost = urlHost(current.sourceUrl);
    const existingHost = urlHost(existing.source_url);
    if (currentHost && existingHost && currentHost !== existingHost) return false;
  }
  const currentTitle = normalize(current.title).split(/\s+/).filter(Boolean);
  const existingTitle = normalize(existing.title || oldData.title).split(/\s+/).filter(Boolean);
  const titleScore = jaccard(currentTitle, existingTitle);
  if (titleScore >= 0.85) {
    const currentDescription = [current.overview, ...(current.responsibilities || []), ...(current.requirements || [])].join(' ');
    const oldDescription = [oldData.overview, ...(oldData.responsibilities || []), ...(oldData.requirements || [])].join(' ');
    if (!normalize(currentDescription) || !normalize(oldDescription) || jaccard(shingles(currentDescription), shingles(oldDescription)) >= 0.8) return true;
  }

  const currentApply = current.apply || {};
  const oldApply = existing.apply || {};
  const sameUrl = canonicalizeUrl(currentApply.url) && canonicalizeUrl(currentApply.url) === canonicalizeUrl(oldApply.url);
  const oldEmails = new Set((oldApply.emails || []).map((email) => String(email).toLowerCase()));
  const sameEmail = (currentApply.emails || []).some((email) => oldEmails.has(String(email).toLowerCase()));
  return Boolean((sameUrl || sameEmail) && titleScore >= 0.7);
}

function isFresh(publishedAt, freshnessHours = 72, now = new Date(), firstSeenAt = now) {
  const publicationTime = Date.parse(publishedAt || '');
  const firstSeenTime = Date.parse(firstSeenAt || '') || now.getTime();
  const timestamp = Number.isFinite(publicationTime) ? publicationTime : firstSeenTime;
  return timestamp <= now.getTime() + 24 * 60 * 60 * 1000 &&
    now.getTime() - timestamp <= Math.max(1, Number(freshnessHours) || 72) * 60 * 60 * 1000;
}

module.exports = { canonicalizeUrl, createJobDedupeKey, contentHash, normalize, isFresh, jaccard, shingles, isSimilarJob };
