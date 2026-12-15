import axios from 'axios';
import sourceUtilsModule from './source-utils.js';
const { finalResponseUrl, isSafeDestination } = sourceUtilsModule;

const UA = 'Mozilla/5.0 (compatible; BikatTechBot/1.0; +https://t.me/bikatTech)';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MIN_HOST_DELAY_MS = 1500;
const RETRIES = 3;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_CACHE_ENTRIES = 100;
const hostQueues = new Map();
const lastHostRequestAt = new Map();
const robotsCache = new Map();
const responseCache = new Map();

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
  data,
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
        data,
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

export default { sleep, MIN_HOST_DELAY_MS, request, requestOnce, robotsAllowed, robotsPolicy, getResponse, get };
