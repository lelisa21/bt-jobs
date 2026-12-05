// Fetches listing pages / feeds / public Telegram channels and extracts clean text.
const cheerio = require('cheerio');
const axios = require('axios');
const Parser = require('rss-parser');
const net = require('node:net');
const cfg = require('../config');
const { isDirectApplicationUrl } = require('../jobs/application-link');
const { extractPublicationValue } = require('./publication-date');

const UA = 'Mozilla/5.0 (compatible; BikatTechBot/1.0; +https://t.me/bikatTech)';
const rssParser = new Parser({ customFields: { item: [['content:encoded', 'contentEncoded']] } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN_HOST_DELAY_MS = 1500;
const RETRIES = 3;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_CACHE_ENTRIES = 100;
const hostQueues = new Map();
const lastHostRequestAt = new Map();
const robotsCache = new Map();
const responseCache = new Map();
const APPLY_RE = /\b(?:apply|application|how to apply|submit (?:an? )?(?:application|resume|cv))\b/i;
const APPLY_PATH_RE = /(?:^|\/)(?:job[-_])?(?:application|apply)(?:\/|$)/i;
const NOT_APPLY_PATH_RE = /\/(?:login|signin|signup|register|career(?:-guide)?|help|faq)(?:\/|$)/i;
const BAD_PATH = /\/(login|signin|signup|register|about|contact|privacy|terms|category|categories|tag|tags|page|blog|faq|pricing|employers?|companies|company)(\/|$|\?)/i;
const ORIGINAL_SOURCE_LABEL = /\b(?:original (?:source|job|listing|posting)|posted on|apply (?:on|via|through|now|here)|(?:view|see) (?:the )?(?:(?:original|full) )?(?:job|listing|posting|details)|source (?:job|listing|posting))\b/i;
const JOB_POSTING_PATH = /(?:^|\/)(?:jobs?|job[-_]details?|vacanc(?:y|ies)|positions?|opportunities?|careers?)(?:\/|[-_])[^/?]+/i;
const MAX_ORIGINAL_SOURCE_HOPS = 3;

function enqueueHost(url, operation, minDelay = MIN_HOST_DELAY_MS) {
  const hostname = new URL(url).hostname.toLowerCase();
  const previous = hostQueues.get(hostname) || Promise.resolve();
  const current = previous.catch(() => {}).then(async () => {
    const wait = (lastHostRequestAt.get(hostname) || 0) + minDelay - Date.now();
    if (wait > 0) await sleep(wait);
    lastHostRequestAt.set(hostname, Date.now());
    return operation();
  });
  hostQueues.set(hostname, current.catch(() => {}));
  if (hostQueues.size > 200) hostQueues.delete(hostQueues.keys().next().value);
  if (lastHostRequestAt.size > 200) lastHostRequestAt.delete(lastHostRequestAt.keys().next().value);
  return current;
}

function retryDelay(error, attempt) {
  const value = error.response && error.response.headers && error.response.headers['retry-after'];
  if (value) {
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const timestamp = Date.parse(value);
    if (Number.isFinite(timestamp)) return Math.max(0, timestamp - Date.now());
  }
  return Math.min(30_000, 500 * (2 ** (attempt - 1)) + Math.floor(Math.random() * 300));
}

async function requestOnce(url, headers = {}, {
  minDelay = MIN_HOST_DELAY_MS,
  allowHttpErrors = false,
  method = 'GET',
  timeoutMs = 25_000,
  maxAttempts = RETRIES,
} = {}) {
  let lastError;
  const attempts = Number.isInteger(maxAttempts) ? Math.max(1, Math.min(maxAttempts, RETRIES)) : RETRIES;
  const timeout = Number.isFinite(timeoutMs) ? Math.max(1_000, Math.min(timeoutMs, 25_000)) : 25_000;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await enqueueHost(url, () => axios.request({
        url,
        method,
        headers: {
          'User-Agent': UA,
          'Accept-Language': 'en',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          ...headers,
        },
        timeout,
        maxRedirects: 0,
        maxContentLength: MAX_RESPONSE_BYTES,
        responseType: 'text',
        validateStatus: () => true,
      }), minDelay);
      if (response.status === 304) return response;
      if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.location) return response;
      if (response.status >= 200 && response.status < 300) return response;
      if (allowHttpErrors) return response;
      const error = new Error(`HTTP ${response.status}`);
      error.response = response;
      throw error;
    } catch (error) {
      lastError = error;
      const status = Number(error.response && error.response.status || 0);
      const retryable = status === 429 || status >= 500 ||
        /timeout|network|ECONN|ENOTFOUND|ETIMEDOUT|socket hang up/i.test(error.message || '');
      if (!retryable || attempt === attempts) break;
      await sleep(retryDelay(error, attempt));
    }
  }
  const status = lastError && lastError.response && lastError.response.status;
  throw new Error(`${status ? `HTTP ${status}` : lastError.message} for ${url}`, { cause: lastError });
}

async function request(url, headers = {}, options = {}) {
  const maxRedirects = 5;
  let current = url;
  for (let redirects = 0; redirects <= maxRedirects; redirects++) {
    if (options.respectRobots !== false) {
      const parsed = new URL(current);
      const policy = await robotsPolicy(current, options);
      if (policy.status === 401 || policy.status === 403 || !robotsAllowed(policy.body, `${parsed.pathname}${parsed.search}`)) {
        throw new Error(`Blocked by robots.txt: ${current}`);
      }
    }
    const response = await requestOnce(current, headers, options);
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      if (!response.request) response.request = {};
      if (!response.request._redirectable) response.request._redirectable = {};
      response.request._redirectable._currentUrl = current;
      return response;
    }
    if (redirects === maxRedirects) throw new Error(`Too many redirects for ${url}`);
    const location = response.headers.location;
    if (!location) throw new Error(`Redirect without a Location header for ${current}`);
    current = new URL(location, current).toString();
    if (!isSafeDestination(current)) throw new Error(`Blocked unsafe redirect destination: ${current}`);
  }
  throw new Error(`Too many redirects for ${url}`);
}

function robotsAllowed(body, pathname) {
  const groups = [];
  let agents = [];
  let rules = [];
  const finish = () => { if (agents.length) groups.push({ agents, rules }); };
  for (const rawLine of String(body || '').split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === 'user-agent') {
      if (rules.length) { finish(); agents = []; rules = []; }
      agents.push(value.toLowerCase());
    } else if ((name === 'allow' || name === 'disallow') && agents.length && value) {
      rules.push({ allow: name === 'allow', path: value });
    }
  }
  finish();
  const exact = groups.filter((group) => group.agents.some((agent) => agent !== '*' && UA.toLowerCase().includes(agent)));
  const selected = exact.length ? exact : groups.filter((group) => group.agents.includes('*'));
  const rulesForAgent = selected.flatMap((group) => group.rules)
    .filter((rule) => pathname.startsWith(rule.path))
    .sort((a, b) => b.path.length - a.path.length);
  return !rulesForAgent.length || rulesForAgent[0].allow;
}

async function robotsPolicy(url, options = {}) {
  const parsed = new URL(url);
  const origin = parsed.origin;
  const cached = robotsCache.get(origin);
  if (cached && cached.expiresAt > Date.now()) return cached;
  let policy = { body: '', status: 404 };
  try {
    const response = await request(`${origin}/robots.txt`, {}, {
      allowHttpErrors: true,
      respectRobots: false,
      timeoutMs: options.timeoutMs,
      maxAttempts: options.maxAttempts,
    });
    policy = { body: response.data, status: response.status };
  } catch (error) {
    if (/HTTP 401|HTTP 403/.test(error.message)) policy = { body: '', status: 403 };
    else throw error;
  }
  const value = { ...policy, expiresAt: Date.now() + 6 * 60 * 60 * 1000 };
  robotsCache.set(origin, value);
  if (robotsCache.size > 300) robotsCache.delete(robotsCache.keys().next().value);
  return value;
}

async function getResponse(url, {
  respectRobots = true,
  conditional = false,
  minDelay = MIN_HOST_DELAY_MS,
  headers: customHeaders = {},
  timeoutMs,
  maxAttempts,
} = {}) {
  const parsed = new URL(url);
  if (respectRobots) {
    const policy = await robotsPolicy(url, { timeoutMs, maxAttempts });
    if (policy.status === 401 || policy.status === 403 || !robotsAllowed(policy.body, `${parsed.pathname}${parsed.search}`)) {
      throw new Error(`Blocked by robots.txt: ${url}`);
    }
  }
  const cached = responseCache.get(url);
  const headers = { ...customHeaders };
  if (conditional && cached && cached.etag) headers['If-None-Match'] = cached.etag;
  if (conditional && cached && cached.lastModified) headers['If-Modified-Since'] = cached.lastModified;
  const response = await request(url, headers, { minDelay, respectRobots, timeoutMs, maxAttempts });
  const resolvedUrl = finalResponseUrl(response, url);
  if (response.status === 304 && cached) return { data: cached.data, unchanged: true, url: cached.url || resolvedUrl };
  if (!conditional) return { data: response.data, unchanged: false, url: resolvedUrl };
  const entry = {
    data: response.data,
    etag: response.headers.etag || null,
    lastModified: response.headers['last-modified'] || null,
    url: resolvedUrl,
    updatedAt: Date.now(),
  };
  responseCache.delete(url);
  responseCache.set(url, entry);
  if (responseCache.size > MAX_RESPONSE_CACHE_ENTRIES) responseCache.delete(responseCache.keys().next().value);
  return { data: entry.data, unchanged: false, url: entry.url };
}

async function get(url, options) {
  return (await getResponse(url, options)).data;
}

const clean = (s) =>
  (s || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const host = (h) => h.replace(/^www\./, '');

function cardPublishedAt($, $a) {
  let node = $a;
  for (let depth = 0; depth < 5 && node.length; depth++, node = node.parent()) {
    let value = null;
    node.find('[title]').addBack('[title]').each((_, element) => {
      const title = clean($(element).attr('title') || '');
      if (/^(?:posted|published|added)\b/i.test(title)) {
        value = extractPublicationValue(title) || title;
        return false;
      }
    });
    if (value) return value;
    value = extractPublicationValue(node.text());
    if (value) return value;
  }
  return null;
}

function absolute(href, base) {
  try {
    const u = new URL(href, base);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = '';
    return u;
  } catch {
    return null;
  }
}

function normalizedUrl(value) {
  try {
    const url = new URL(value);
    url.hash = '';
    return url.href.replace(/\/$/, '').toLowerCase();
  } catch {
    return '';
  }
}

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

function listHtml(source, $) {
  const sel = source.linkSelector || 'a[href]';
  const pattern = source.linkPattern ? new RegExp(source.linkPattern) : null;
  const baseHost = host(new URL(source.url).hostname);
  const out = new Map();

  $(sel).each((_, el) => {
    const $a = $(el).is('a') ? $(el) : $(el).find('a[href]').first();
    const href = $a.attr('href');
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href)) return;
    const u = absolute(href, source.url);
    if (!u) return;
    if (!source.allowExternal && host(u.hostname) !== baseHost) return;
    let title = clean($a.text()).replace(/\n/g, ' ');
    const cardSelector = source.cardSelector || source.config && source.config.cardSelector;
    const titleSelector = source.titleSelector || source.config && source.config.titleSelector;
    if (cardSelector && titleSelector) {
      const $card = $a.closest(cardSelector);
      const cardTitles = $card.find(titleSelector).toArray()
        .map((element) => clean($(element).text()).replace(/\n/g, ' '))
        .filter((candidate) => candidate.length >= 10)
        .sort((left, right) => right.length - left.length);
      if (cardTitles[0]) title = cardTitles[0];
    }
    const p = u.pathname + u.search;
    if (pattern) {
      if (!pattern.test(p)) return;
    } else if (p === '/' || BAD_PATH.test(p) || title.length < 12) {
      return;
    }
    if (u.toString() === absolute(source.url, source.url)?.toString()) return;
    const publishedAt = cardPublishedAt($, $a);
    if (!out.has(u.toString())) out.set(u.toString(), { url: u.toString(), title, publishedAt });
    else if (!out.get(u.toString()).publishedAt && publishedAt) out.get(u.toString()).publishedAt = publishedAt;
  });
  return [...out.values()];
}

async function listRss(source, xml) {
  const feed = await rssParser.parseString(xml);
  return (feed.items || []).map((item) => {
    const url = item.link && absolute(item.link, source.url);
    if (!url) return null;
    const raw = item.contentEncoded || item.content || item.contentSnippet || item.summary || item.description || '';
    const text = clean(cheerio.load(`<div>${raw}</div>`)('div').text());
    return {
      url: url.toString(),
      title: clean(item.title),
      text,
      publishedAt: item.pubDate || item.isoDate || item.published || null,
    };
  }).filter(Boolean);
}

function pathValue(value, path) {
  if (!path) return value;
  const parts = String(path).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  return parts.reduce((current, part) => current == null ? undefined : current[part], value);
}

function listApi(source, body) {
  let payload;
  try { payload = JSON.parse(body); } catch (error) { throw new Error(`API source returned invalid JSON: ${error.message}`); }
  const mapping = source.config || source;
  const records = pathValue(payload, mapping.itemsPath || mapping.items_path) || (Array.isArray(payload) ? payload : []);
  if (!Array.isArray(records)) throw new Error('API source itemsPath must resolve to an array');
  return records.map((record) => {
    const rawUrl = pathValue(record, mapping.urlPath || mapping.url_path || 'url') || pathValue(record, 'link');
    const url = rawUrl && absolute(rawUrl, source.url);
    if (!url) return null;
    const rawText = pathValue(record, mapping.textPath || mapping.text_path || 'description') || '';
    const applyUrl = pathValue(record, mapping.applyUrlPath || mapping.apply_url_path);
    return {
      url: url.toString(),
      title: clean(pathValue(record, mapping.titlePath || mapping.title_path || 'title') || ''),
      text: clean(typeof rawText === 'string' ? rawText : JSON.stringify(rawText)),
      publishedAt: pathValue(record, mapping.publishedAtPath || mapping.published_at_path || 'publishedAt') || null,
      candidates: applyUrl ? [`"API application URL" -> ${new URL(applyUrl, source.url).toString()}`] : [],
    };
  }).filter(Boolean);
}

function listSitemap(source, xml) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const pattern = source.linkPattern ? new RegExp(source.linkPattern) : null;
  const items = [];
  $('urlset > url, sitemapindex > sitemap').each((_, element) => {
    const loc = clean($(element).children('loc').first().text());
    const url = loc && absolute(loc, source.url);
    if (!url || (pattern && !pattern.test(url.pathname + url.search))) return;
    const titleNode = $(element).children('title').first().text();
    const lastmod = $(element).children('lastmod').first().text() || null;
    const lastSegment = url.pathname.split('/').filter(Boolean).pop() || url.hostname;
    items.push({ url: url.toString(), title: clean(titleNode || decodeURIComponent(lastSegment).replace(/[-_]+/g, ' ')), text: '', publishedAt: lastmod });
  });
  return items;
}

function listTelegram(source, html) {
  const m = source.url.match(/t\.me\/(?:s\/)?([A-Za-z0-9_]+)/);
  if (!m) throw new Error(`Bad telegram url: ${source.url}`);
  const $ = cheerio.load(html);
  const items = [];
  $('.tgme_widget_message[data-post]').each((_, el) => {
    const $message = $(el);
    const post = $message.attr('data-post'); // channel/123
    const $t = $message.find('.tgme_widget_message_text').first();
    if (!post || !$t.length) return;
    $t.find('br').replaceWith('\n');
    const links = $t.find('a[href]').map((__, a) => $(a).attr('href')).get().filter((h) => /^https?:/.test(h));
    const text = clean($t.text());
    items.push({
      url: `https://t.me/${post}`,
      title: text.split('\n').find((l) => l.trim()) || '',
      text,
      candidates: links.map((l) => `link -> ${l}`),
      publishedAt: $message.find('.tgme_widget_message_date time').attr('datetime') || null,
    });
  });
  return items.reverse(); // newest first
}

async function listItems(source) {
  const response = await getResponse(source.url, {
    respectRobots: source.respect_robots !== false && source.respectRobots !== false,
    conditional: true,
    minDelay: Number.isFinite(source.min_request_delay_ms) ? source.min_request_delay_ms : MIN_HOST_DELAY_MS,
    headers: source.headers || source.config && source.config.headers || {},
  });
  if (response.unchanged) return Object.assign([], { unchanged: true });
  const body = response.data;
  if (source.type === 'api') return listApi(source, body);
  if (source.type === 'sitemap') {
    const entries = listSitemap(source, body);
    if (!/<sitemapindex\b/i.test(body)) return entries;
    const nested = [];
    for (const entry of entries.slice(0, 20)) {
      const nestedXml = await get(entry.url, {
        respectRobots: source.respect_robots !== false,
        minDelay: Number.isFinite(source.min_request_delay_ms) ? source.min_request_delay_ms : MIN_HOST_DELAY_MS,
        headers: source.headers || source.config && source.config.headers || {},
      });
      nested.push(...listSitemap(source, nestedXml));
    }
    return nested;
  }
  const type = source.type || (/<(rss|feed)[\s>]/i.test(body.slice(0, 2000)) ? 'rss' : 'html');
  if (type === 'rss') return listRss(source, body);
  if (type === 'telegram') return listTelegram(source, body);
  return listHtml(source, cheerio.load(body));
}

/* ---------- detail pages ---------- */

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

function finalResponseUrl(response, fallback) {
  return response.request && response.request.res && response.request.res.responseUrl ||
    response.request && response.request._redirectable && response.request._redirectable._currentUrl ||
    fallback;
}

function isSafeDestination(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    if (url.username || url.password || net.isIP(host)) return false;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
    if (/^(?:127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return false;
    const private172 = host.match(/^172\.(\d+)\./);
    if (private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31) return false;
    return true;
  } catch { return false; }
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
            publishedAt: resolved.publishedAt || publishedAt || null,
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
    publishedAt: publishedAt || null,
    ...(traceOriginalSource ? { sourceResolution } : {}),
  };
}

/* ---------- source registry ---------- */

function loadSources() {
  const fs = require('fs');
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

module.exports = { listItems, fetchDetail, loadSources, sleep, robotsAllowed, resolveApplicationCandidates, getResponse, candidatesFrom, listApi, listSitemap, pathValue };
