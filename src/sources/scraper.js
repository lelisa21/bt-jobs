// Fetches listing pages / feeds / public Telegram channels and extracts clean text.
import * as cheerio from 'cheerio';
import fs from 'fs';
import cfg from '../config.js';
import applicationLinkModule from '../jobs/application-link.js';
const { isDirectApplicationUrl } = applicationLinkModule;
import publicationDateModule from './publication-date.js';
const { extractPublicationValue } = publicationDateModule;
import sourceUtilsModule from './source-utils.js';
const { clean, host, absolute, normalizedUrl, finalResponseUrl, isSafeDestination } = sourceUtilsModule;
import sourceHttpModule from './source-http.js';
const { sleep, MIN_HOST_DELAY_MS, request, robotsAllowed, robotsPolicy, getResponse, get } = sourceHttpModule;
import listingParserModule from './listing-parser.js';
const { listItems: parseItems, listApi, listAfriwork, listSitemap, pathValue } = listingParserModule;

const APPLY_RE = /\b(?:apply|application|how to apply|submit (?:an? )?(?:application|resume|cv))\b/i;
const APPLY_PATH_RE = /(?:^|\/)(?:job[-_])?(?:application|apply)(?:\/|$)/i;
const NOT_APPLY_PATH_RE = /\/(?:login|signin|signup|register|career(?:-guide)?|help|faq)(?:\/|$)/i;
const ORIGINAL_SOURCE_LABEL = /\b(?:original (?:source|job|listing|posting)|posted on|apply (?:on|via|through|now|here)|(?:view|see) (?:the )?(?:(?:original|full) )?(?:job|listing|posting|details)|source (?:job|listing|posting))\b/i;
const JOB_POSTING_PATH = /(?:^|\/)(?:jobs?|job[-_]details?|vacanc(?:y|ies)|positions?|opportunities?|careers?)(?:\/|[-_])[^/?]+/i;
const MAX_ORIGINAL_SOURCE_HOPS = 3;
function isOriginalListingUrl(value, baseUrl) {
  const url = absolute(value, baseUrl);
  if (!url || !isSafeDestination(url.href) || host(url.hostname) === host(new URL(baseUrl).hostname)) return false;
  if (!JOB_POSTING_PATH.test(url.pathname) || /(?:^|\/)(?:apply|applications?|login|signin|signup|register)(?:\/|$)/i.test(url.pathname)) return false;
  return !isDirectApplicationUrl(url.href, baseUrl);
}

function findOriginalListingUrl($, baseUrl, structuredUrl) {
  const candidates = new Map();
  const add = (href, label, priority) => {
    const url = absolute(href, baseUrl);
    if (!url || !isOriginalListingUrl(url.href, baseUrl)) return;
    const current = candidates.get(url.href);
    if (!current || priority < current.priority) candidates.set(url.href, { url: url.href, label, priority });
  };

  add(structuredUrl, 'structured job URL', 0);
  add($('link[rel="canonical"]').first().attr('href'), 'canonical link', 0);
  add($('meta[property="og:url"]').first().attr('content'), 'Open Graph URL', 1);
  $('a[href]').each((_, element) => {
    const label = clean([
      $(element).text(),
      $(element).attr('aria-label'),
      $(element).attr('title'),
    ].filter(Boolean).join(' ')).replace(/\n/g, ' ').slice(0, 120);
    if (ORIGINAL_SOURCE_LABEL.test(label)) add($(element).attr('href'), label, 2);
  });
  return [...candidates.values()].sort((left, right) => left.priority - right.priority)[0] || null;
}

function sameOpportunityTitle(leftValue, rightValue) {
  const ignored = new Set(['apply', 'career', 'job', 'new', 'opportunity', 'position', 'vacancy']);
  const words = (value) => String(value || '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 1 && !ignored.has(word));
  const left = new Set(words(leftValue));
  const right = new Set(words(rightValue));
  const minimum = Math.min(left.size, right.size);
  if (!minimum) return false;
  if (left.size === right.size && [...left].every((word) => right.has(word))) return true;
  if (minimum < 2) return false;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared >= 2 && shared / minimum >= 0.6;
}

/* ---------- listing pages ---------- */

async function listItems(source) {
  return parseItems(source, {
    getResponse,
    get,
    post: (url, options) => request(url, options.headers, options),
    minDelay: MIN_HOST_DELAY_MS,
    timeZone: cfg.jobTimeZone,
  });
}

function candidatesFrom($, base, text) {
  const out = new Set();
  const sourceHost = new URL(base).hostname.replace(/^www\./i, '').toLowerCase();
  const emailCandidates = new Map();
  const addEmail = (addressValue, subject, context = '') => {
    const address = String(addressValue || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return;
    const domain = address.split('@')[1];
    if (domain === sourceHost || domain.endsWith(`.${sourceHost}`)) return;
    if (/^(?:noreply|no-reply|support|help|info)\b/i.test(address.split('@')[0])) return;
    if (!/\b(?:apply|application|submit|send (?:your )?(?:cv|resume)|email your)\b/i.test(context)) return;
    const score = /\bhow to apply\b/i.test(context) ? 3 : /\b(?:apply|application|submit)\b/i.test(context) ? 2 : 1;
    const previous = emailCandidates.get(address);
    if (!previous || score > previous.score) emailCandidates.set(address, { score, subject: subject || previous?.subject || null });
  };
  const addUrl = (label, href) => {
    const url = absolute(href, base);
    const page = new URL(base);
    const isSameHostApplyRedirect = url && APPLY_RE.test(label) &&
      host(url.hostname) === host(page.hostname) && APPLY_PATH_RE.test(url.pathname) &&
      url.href !== page.href && !NOT_APPLY_PATH_RE.test(url.pathname);
    if (url && (isDirectApplicationUrl(url.href, base, label) || isSameHostApplyRedirect)) {
      out.add(`"${label || 'Application'}" -> ${url}`);
    }
  };
  $('a[href]').each((_, a) => {
    const href = $(a).attr('href') || '';
    const label = clean([
      $(a).text(),
      $(a).attr('aria-label'),
      $(a).attr('title'),
    ].filter(Boolean).join(' ')).replace(/\n/g, ' ').slice(0, 120);
    const url = absolute(href, base);
    const applicationPath = url && APPLY_PATH_RE.test(url.pathname);
    if (/^mailto:/i.test(href)) {
      try {
        const mailto = new URL(href);
        const address = decodeURIComponent(mailto.pathname).split(',')[0].trim();
        const subject = mailto.searchParams.get('subject');
        const context = [label, $(a).parent().text()].join(' ');
        addEmail(address, subject, context);
      } catch {}
    }
    else if (/^tel:/i.test(href)) out.add(`phone -> ${href.replace(/^tel:/i, '')}`);
    else if (url && (APPLY_RE.test(label) || applicationPath) &&
        (applicationPath || !NOT_APPLY_PATH_RE.test(url.pathname))) addUrl(label, href);
  });
  $('[data-apply-url], [data-application-url], [data-apply-link], [data-application-link]').each((_, element) => {
    const href = $(element).attr('data-apply-url') ||
      $(element).attr('data-application-url') ||
      $(element).attr('data-apply-link') ||
      $(element).attr('data-application-link');
    addUrl($(element).text() || 'Application form', href);
  });
  $('[data-url], [data-href], [onclick]').each((_, element) => {
    const label = clean([
      $(element).text(),
      $(element).attr('aria-label'),
      $(element).attr('title'),
    ].filter(Boolean).join(' '));
    const href = $(element).attr('data-url') ||
      $(element).attr('data-href') ||
      ($(element).attr('onclick') || '').match(/(?:window\.)?(?:location(?:\.href)?\s*=\s*|open\s*\(\s*)['"]([^'"]+)/i)?.[1];
    const url = absolute(href, base);
    if (url && (APPLY_RE.test(label) || APPLY_PATH_RE.test(url.pathname))) addUrl(label || 'Application form', href);
  });
  $('form[action]').each((_, element) => {
    if (String($(element).attr('method') || 'get').toLowerCase() !== 'get') return;
    const href = $(element).attr('action');
    const url = absolute(href, base);
    if (url && APPLY_PATH_RE.test(url.pathname)) addUrl('Application form', href);
  });
  $('button[formaction], input[formaction]').each((_, element) => {
    const label = clean([
      $(element).text(),
      $(element).attr('value'),
      $(element).attr('aria-label'),
      $(element).attr('title'),
    ].filter(Boolean).join(' '));
    const href = $(element).attr('formaction');
    const url = absolute(href, base);
    const formMethod = String($(element).closest('form').attr('method') || 'get').toLowerCase();
    if (url && formMethod === 'get' && (APPLY_RE.test(label) || APPLY_PATH_RE.test(url.pathname))) addUrl(label, href);
  });
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const href = match[0].replace(/[),.;\]]+$/, '');
    const context = text.slice(Math.max(0, match.index - 180), match.index).replace(/\s+/g, ' ').trim();
    const url = absolute(href, base);
    if (url && (APPLY_RE.test(context) || APPLY_PATH_RE.test(url.pathname))) {
      addUrl(context.trim().slice(-120) || 'Application URL', href);
    }
  }
  const lines = String(text || '').split(/\r?\n/);
  const emailPattern = /[A-Z0-9._%+-]+\s*(?:@|\[at\]|\(at\)|\s+at\s+)\s*[A-Z0-9.-]+\s*(?:\.|\[dot\]|\(dot\)|\s+dot\s+)\s*[A-Z]{2,}/gi;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const context = lines.slice(Math.max(0, index - 2), Math.min(lines.length, index + 3)).join(' ');
    const proximity = /\b(apply|application|submit|send (?:your )?(?:cv|resume)|email your)\b/i.test(context);
    if (!proximity) continue;
    for (const match of line.matchAll(emailPattern)) {
      const address = match[0]
        .replace(/\s*(?:\[at\]|\(at\)|\s+at\s+)\s*/i, '@')
        .replace(/\s*(?:\[dot\]|\(dot\)|\s+dot\s+)\s*/ig, '.')
        .replace(/\s+/g, '')
        .toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) continue;
      const domain = address.split('@')[1] || '';
      if (domain === sourceHost || domain.endsWith(`.${sourceHost}`)) continue;
      if (/^(?:noreply|no-reply|support|help|info)\b/i.test(address.split('@')[0])) continue;
      addEmail(address, null, context);
    }
  }
  [...emailCandidates.entries()]
    .sort((left, right) => right[1].score - left[1].score)
    .forEach(([email, candidate]) => out.add(`email -> ${email}${candidate.subject ? `; subject -> ${candidate.subject}` : ''}`));
  return [...out];
}

async function resolveApplicationCandidates(candidates, listingUrl, { requestFn = request, robotsFn = robotsPolicy } = {}) {
  const resolved = [];
  for (const candidate of candidates) {
    const match = String(candidate).match(/->\s*(https?:\/\/\S+)/i);
    if (!match) { resolved.push(candidate); continue; }
    const original = match[1].replace(/[),.;\]]+$/, '');
    if (!isSafeDestination(original)) continue;
    try {
      const policy = await robotsFn(original);
      const parsed = new URL(original);
      if (policy.status === 401 || policy.status === 403 || !robotsAllowed(policy.body, `${parsed.pathname}${parsed.search}`)) continue;
      let response;
      try {
        response = await requestFn(original, {}, { method: 'HEAD', allowHttpErrors: true });
        if ([403, 405, 501].includes(response.status)) {
          response = await requestFn(original, {}, { allowHttpErrors: true });
        }
      } catch (error) {
        if (/Blocked by robots\.txt/.test(error.message)) throw error;
        response = await requestFn(original, {}, { allowHttpErrors: true });
      }
      const finalUrl = finalResponseUrl(response, original);
      if (!isSafeDestination(finalUrl)) continue;
      const label = candidate.slice(0, candidate.indexOf('->')).trim();
      if (isDirectApplicationUrl(finalUrl, listingUrl, label)) resolved.push(`${label} -> ${finalUrl}`);
    } catch {
      // An unresolved destination is safer to omit than to publish as verified.
    }
  }
  return resolved;
}

function schemaText(value) {
  if (typeof value === 'string' || typeof value === 'number') return clean(String(value));
  if (Array.isArray(value)) return value.map(schemaText).filter(Boolean).join(', ');
  if (!value || typeof value !== 'object') return null;
  return schemaText(value.name || value.value || value.description || value.address);
}

function schemaLocation(value) {
  const places = Array.isArray(value) ? value : [value];
  const parts = [];
  for (const place of places) {
    const address = place && place.address;
    if (typeof address === 'string') {
      parts.push(address);
      continue;
    }
    if (!address || typeof address !== 'object') continue;
    const country = address.addressCountry && (address.addressCountry.name || address.addressCountry);
    const values = [address.addressLocality, address.addressRegion, country]
      .map(schemaText)
      .filter(Boolean);
    for (const part of values) {
      if (part === 'ET') {
        if (!parts.some((existing) => /ethiopia/i.test(existing))) parts.push('Ethiopia');
      } else if (!parts.some((existing) => existing.toLowerCase().includes(part.toLowerCase()))) {
        parts.push(part);
      }
    }
  }
  return parts.join(', ') || null;
}

function findJobPosting($, pageUrl) {
  let posting = null;
  $('script[type="application/ld+json"]').each((_, element) => {
    if (posting) return;
    let data;
    try {
      data = JSON.parse($(element).contents().text());
    } catch (err) {
      console.warn(`[sources] invalid JSON-LD on ${pageUrl}: ${err.message}`);
      return;
    }

    const records = [];
    const collect = (value) => {
      if (Array.isArray(value)) {
        value.forEach(collect);
      } else if (value && typeof value === 'object') {
        records.push(value);
        if (value['@graph']) collect(value['@graph']);
      }
    };
    collect(data);
    posting = records.find((record) => {
      const type = Array.isArray(record['@type']) ? record['@type'].join(' ') : record['@type'];
      return /\bJobPosting\b/i.test(String(type || ''));
    }) || null;
  });

  if (!posting) return null;
  const employmentTypes = {
    FULL_TIME: 'Full-time',
    PART_TIME: 'Part-time',
    CONTRACTOR: 'Contract',
    TEMPORARY: 'Temporary',
    INTERN: 'Internship',
    VOLUNTEER: 'Volunteer',
  };
  const employmentType = schemaText(posting.employmentType);
  const locationType = schemaText(posting.jobLocationType);
  const deadline = schemaText(posting.validThrough);
  const date = deadline && Date.parse(deadline);

  return {
    url: schemaText(posting.url),
    title: schemaText(posting.title),
    company: schemaText(posting.hiringOrganization),
    location: schemaLocation(posting.jobLocation),
    workplace: locationType === 'TELECOMMUTE' ? 'Remote' : null,
    jobType: employmentTypes[employmentType] || employmentType,
    deadline: Number.isFinite(date) ? new Date(date).toISOString().slice(0, 10) : deadline,
    deadlineIso: Number.isFinite(date) ? new Date(date).toISOString().slice(0, 10) : null,
    publishedAt: schemaText(posting.datePosted),
    vacancies: schemaText(posting.totalJobOpenings),
    salaryBenefits: schemaText(posting.jobBenefits) || schemaText(posting.baseSalary),
    qualification: schemaText(posting.educationRequirements),
    experience: schemaText(posting.experienceRequirements),
    skills: schemaText(posting.skills),
    description: schemaText(posting.description),
    applicationUrl: [posting.directApplyUrl, posting.applicationUrl, posting.applyUrl]
      .map(schemaText)
      .find(Boolean) || null,
  };
}

function findStructuredOpportunity($, pageUrl) {
  const records = [];
  $('script[type="application/ld+json"]').each((_, element) => {
    let data;
    try { data = JSON.parse($(element).contents().text()); } catch { return; }
    const collect = (value) => {
      if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === 'object') {
        records.push(value);
        if (value['@graph']) collect(value['@graph']);
      }
    };
    collect(data);
  });
  const structured = records.find((record) => {
    const type = Array.isArray(record['@type']) ? record['@type'].join(' ') : String(record['@type'] || '');
    return /\b(?:Event|Course|EducationalOccupationalProgram)\b/i.test(type);
  });
  if (!structured) return null;
  const offers = Array.isArray(structured.offers) ? structured.offers[0] : structured.offers;
  const location = schemaLocation(structured.location);
  const isOnline = /online|virtual/i.test(schemaText(structured.eventAttendanceMode) || '');
  const startDate = schemaText(structured.startDate);
  const endDate = schemaText(structured.endDate);
  const applicationUrl = schemaText(structured.applicationUrl) || schemaText(structured.registrationUrl) || schemaText(offers && offers.url);
  return {
    type: schemaText(structured['@type']),
    title: schemaText(structured.name),
    organisation: schemaText(structured.organizer) || schemaText(structured.provider) || schemaText(structured.sponsor),
    location: isOnline ? 'Online' : location,
    format: isOnline ? 'Online' : null,
    start_date: startDate,
    end_date: endDate,
    overview: schemaText(structured.description),
    funding: schemaText(offers && (offers.price || offers.description)),
    applicationUrl,
  };
}

async function fetchDetail(source, item, options = {}) {
  const traceOriginalSource = options.traceOriginalSource === true;
  // Telegram posts (and feeds without a reachable page) already carry their text.
  if (source.type === 'telegram') {
    return {
      source: source.name,
      url: item.url,
      title: item.title,
      titleObserved: Boolean(item.title),
      text: item.text,
      candidates: item.candidates || [],
      publishedAt: item.publishedAt || null,
      ...(traceOriginalSource ? { sourceResolution: { status: 'not_applicable', steps: [] } } : {}),
    };
  }
  if (source.type === 'api' && item.text) {
    return {
      source: source.name,
      url: item.url,
      title: item.title,
      titleObserved: Boolean(item.title),
      text: item.text,
      candidates: item.candidates || [],
      publishedAt: item.publishedAt || null,
      ...(traceOriginalSource ? { sourceResolution: { status: 'not_applicable', steps: [] } } : {}),
    };
  }
  let html;
  let pageUrl = item.url;
  try {
    const originHop = (options.depth || 0) > 0;
    const response = await (options.fetchPage || getResponse)(item.url, {
      respectRobots: source.respect_robots !== false && source.respectRobots !== false,
      minDelay: Number.isFinite(source.min_request_delay_ms) ? source.min_request_delay_ms : MIN_HOST_DELAY_MS,
      headers: source.headers || source.config && source.config.headers || {},
      timeoutMs: originHop ? 12_000 : undefined,
      maxAttempts: originHop ? 1 : undefined,
    });
    html = response.data;
    pageUrl = response.url || item.url;
  } catch (err) {
    if (item.text) {
      return {
        source: source.name,
        url: item.url,
        title: item.title,
        titleObserved: false,
        text: item.text,
        candidates: [],
        publishedAt: item.publishedAt || extractPublicationValue(item.text),
        ...(traceOriginalSource ? { sourceResolution: { status: 'not_evaluated', steps: [] } } : {}),
      };
    }
    throw err;
  }
  const $ = cheerio.load(html);
  const jobPosting = findJobPosting($, pageUrl);
  const structuredData = findStructuredOpportunity($, pageUrl);
  const fullText = clean($('body').text());
  const publishedAt = jobPosting && jobPosting.publishedAt ||
    $('meta[property="article:published_time"], meta[name="datePublished"], meta[itemprop="datePosted"]').first().attr('content') ||
    $('time[itemprop="datePosted"][datetime], time[pubdate][datetime], time[class*="publish"][datetime]').first().attr('datetime') ||
    item.publishedAt ||
    extractPublicationValue(fullText);
  const observedTitle =
    clean($('h1').first().text()) ||
    $('meta[property="og:title"]').attr('content') ||
    clean($('title').text());
  const title = observedTitle || item.title;

  $('script, style, noscript, svg, nav, footer, aside, form, iframe').remove();
  $('header').filter((_, el) => !$(el).closest('main').length).remove();
  $('br').replaceWith('\n');
  $('li').prepend('- ');
  $('p, li, h1, h2, h3, h4, h5, h6, tr, div').append('\n');

  const $jobColumn = $('h1').first().parents().filter((_, element) => {
    const classes = String($(element).attr('class') || '').split(/\s+/);
    return classes.some((className) => /(?:^|:)col-span-8$/.test(className));
  }).first();
  const $root = source.contentSelector && $(source.contentSelector).length
    ? $(source.contentSelector).first()
    : $jobColumn.length ? $jobColumn
      : $('article').length ? $('article').first()
        : $('main').length ? $('main').first() : $('body');
  const text = clean($root.text());

  // candidates are read from the full DOM before removal would hide footers etc.
  const $full = cheerio.load(html);
  $full('script, style, noscript, svg, nav, header, footer, aside, iframe').remove();
  const rawCandidates = candidatesFrom($full, pageUrl, text);
  if (jobPosting && jobPosting.applicationUrl) {
    const application = absolute(jobPosting.applicationUrl, pageUrl);
    if (application) rawCandidates.unshift(`"Structured application URL" -> ${application}`);
  }
  if (structuredData && structuredData.applicationUrl) {
    const application = absolute(structuredData.applicationUrl, pageUrl);
    if (application) rawCandidates.unshift(`"Structured registration URL" -> ${application}`);
  }
  const visited = new Set(options.visited || []);
  visited.add(normalizedUrl(item.url));
  visited.add(normalizedUrl(pageUrl));
  const originalResolutionEnabled = source.resolve_original_source !== false &&
    !(source.config && source.config.resolve_original_source === false);
  let sourceResolution = null;
  const depth = options.depth || 0;
  if (!originalResolutionEnabled) {
    sourceResolution = { status: 'disabled', steps: [{ fromUrl: pageUrl, outcome: 'disabled' }] };
  } else if (depth >= MAX_ORIGINAL_SOURCE_HOPS) {
    sourceResolution = { status: 'hop_limit', steps: [{ fromUrl: pageUrl, outcome: 'hop_limit' }] };
  } else {
    const original = findOriginalListingUrl($full, pageUrl, jobPosting && jobPosting.url);
    if (!original) {
      sourceResolution = { status: 'no_candidate', steps: [{ fromUrl: pageUrl, outcome: 'no_candidate' }] };
    } else if (visited.has(normalizedUrl(original.url))) {
      sourceResolution = {
        status: 'cycle',
        steps: [{ fromUrl: pageUrl, candidateUrl: original.url, label: original.label, outcome: 'cycle' }],
      };
    } else {
      const step = { fromUrl: pageUrl, candidateUrl: original.url, label: original.label };
      try {
        const originSource = {
          ...source,
          headers: {},
          respect_robots: true,
          respectRobots: true,
          config: { ...(source.config || {}), headers: {} },
        };
        const resolved = await fetchDetail(originSource, { url: original.url, title }, {
          ...options,
          depth: (options.depth || 0) + 1,
          visited,
        });
        if (!resolved.titleObserved) {
          sourceResolution = {
            status: 'title_unverified',
            steps: [{ ...step, outcome: 'title_unverified', resolvedUrl: resolved.url }],
          };
        } else if (sameOpportunityTitle(title, resolved.title)) {
          return {
            ...resolved,
            publishedAt: source.type === 'afriwork'
              ? item.publishedAt || resolved.publishedAt || publishedAt || null
              : resolved.publishedAt || publishedAt || null,
            ...(traceOriginalSource ? {
              sourceResolution: {
                status: 'resolved',
                steps: [
                  { ...step, outcome: 'followed' },
                  ...(resolved.sourceResolution && resolved.sourceResolution.steps || []),
                ],
              },
            } : {}),
          };
        } else {
          sourceResolution = {
            status: 'title_mismatch',
            steps: [{ ...step, outcome: 'title_mismatch', resolvedUrl: resolved.url }],
          };
        }
      } catch (error) {
        process.stderr.write(`[sources] original listing lookup failed for ${original.url}: ${error.message}\n`);
        sourceResolution = {
          status: 'lookup_failed',
          steps: [{ ...step, outcome: 'lookup_failed' }],
        };
      }
    }
  }
  const candidates = source.resolve_application_links === false
    ? rawCandidates
    : await resolveApplicationCandidates(rawCandidates, pageUrl);
  let displaySource = source.name;
  try {
    if (host(new URL(pageUrl).hostname) !== host(new URL(source.url).hostname)) {
      displaySource = host(new URL(pageUrl).hostname);
    }
  } catch {}
  return {
    source: displaySource,
    url: pageUrl,
    title: clean(title).replace(/\n/g, ' '),
    titleObserved: Boolean(observedTitle),
    text: text.length > 150 ? text : clean(item.text || text),
    candidates,
    jobPosting,
    structuredData,
    publishedAt: source.type === 'afriwork'
      ? item.publishedAt || publishedAt || null
      : publishedAt || null,
    ...(traceOriginalSource ? { sourceResolution } : {}),
  };
}

/* ---------- source registry ---------- */

function loadSources() {
  let list = [];
  try {
    list = JSON.parse(fs.readFileSync(cfg.sourcesFile, 'utf8')).filter((s) => s.enabled !== false);
  } catch (err) {
    console.warn(`[sources] could not read ${cfg.sourcesFile}: ${err.message}`);
  }
  cfg.resourceUrls.forEach((url, i) => {
    let name = `resource${i + 1}`;
    try { name = host(new URL(url).hostname); } catch {}
    const type = /t\.me\//.test(url) ? 'telegram' : undefined; // rss vs html auto-detected
    list.push({ name, url, type, enabled: true });
  });
  return list;
}

export default { listItems, fetchDetail, loadSources, sleep, robotsAllowed, resolveApplicationCandidates, getResponse, candidatesFrom, listApi, listAfriwork, listSitemap, pathValue };
