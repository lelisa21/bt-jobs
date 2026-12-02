const URL_PATTERN = /^https?:\/\/\S+$/i;
const BLOCKED_PATH = /(?:^|\/)(?:career-guide|career-advice|help|faq|login|log-in|signin|sign-in|signup|sign-up|register)(?:\/|$)/i;
const ACCOUNT_APPLICATION_PATH = /(?:^|\/)(?:me|my|account|user)\/(?:applications?|profile)(?:\/|$)/i;
const APPLICATION_PATH = /(?:^|\/)(?:job[-_]?application|application[-_]?form|apply[-_]?now)(?:\/|$)/i;
const APPLY_PATH = /(?:^|\/)apply(?:\/|$)/i;
const FORM_HOST = /(?:^|\.)(?:forms\.gle|docs\.google\.com|forms\.office\.com|typeform\.com|jotform\.com)$/i;
const EXPLICIT_APPLY_LABEL = /\b(?:apply|application|submit (?:an? )?application)\b/i;
const JOB_QUERY = /^(?:job|jobid|job_id|listing|listingid|vacancy|vacancyid|position|positionid|application|applicationid|id)$/i;

function parseHttpUrl(value) {
  if (typeof value !== 'string' || !URL_PATTERN.test(value)) return null;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && url.hostname ? url : null;
  } catch {
    return null;
  }
}

function normalizedUrl(url) {
  const copy = new URL(url.href);
  copy.hash = '';
  return copy.href.replace(/\/$/, '');
}

function hasJobIdentifier(url) {
  return [...url.searchParams.keys()].some((key) => JOB_QUERY.test(key));
}

function hasSpecificApplicationPath(pathname) {
  const segments = pathname.split('/').filter(Boolean);
  if (APPLICATION_PATH.test(pathname)) {
    const markerIndex = segments.findIndex((segment) => /^(?:job[-_]?application|application[-_]?form|apply[-_]?now)$/i.test(segment));
    return markerIndex >= 0 && segments.length > markerIndex + 1;
  }
  const applyIndex = segments.findIndex((segment) => /^apply$/i.test(segment));
  if (applyIndex < 0) return false;
  return segments.length > applyIndex + 1 ||
    (applyIndex >= 2 && /^(?:jobs?|vacancies|positions)$/i.test(segments[applyIndex - 2]));
}

function isDirectApplicationUrl(value, listingUrl, label = '') {
  const url = parseHttpUrl(value);
  if (!url || BLOCKED_PATH.test(url.pathname) || ACCOUNT_APPLICATION_PATH.test(url.pathname)) return false;
  const listing = parseHttpUrl(listingUrl);
  if (listing && normalizedUrl(url) === normalizedUrl(listing)) return false;

  if (hasSpecificApplicationPath(url.pathname) || hasJobIdentifier(url)) return true;
  if (FORM_HOST.test(url.hostname)) return true;

  const explicitLabel = EXPLICIT_APPLY_LABEL.test(label);
  if (!explicitLabel) return false;
  if (listing && url.hostname.toLowerCase() === listing.hostname.toLowerCase()) return false;
  return true;
}

module.exports = { isDirectApplicationUrl, parseHttpUrl };
