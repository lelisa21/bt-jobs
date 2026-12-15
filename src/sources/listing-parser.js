import * as cheerio from 'cheerio';
import Parser from 'rss-parser';
import publicationDateModule from './publication-date.js';
const { extractPublicationValue, localDayBounds } = publicationDateModule;
import sourceUtilsModule from './source-utils.js';
const { clean, host, absolute } = sourceUtilsModule;

const rssParser = new Parser({ customFields: { item: [['content:encoded', 'contentEncoded']] } });
const MIN_HOST_DELAY_MS = 1500;
const BAD_PATH = /\/(login|signin|signup|register|about|contact|privacy|terms|category|categories|tag|tags|page|blog|faq|pricing|employers?|companies|company)(\/|$|\?)/i;
const AFRIWORK_GRAPHQL_URL = 'https://api.afriworket.com/v1/graphql';
const AFRIWORK_JOBS_QUERY = `query GetAllJobs($offset: Int!, $limit: Int!, $whereCondition: jobs_bool_exp!, $orderCondition: [jobs_order_by!]) {
  jobs(
    order_by: $orderCondition
    offset: $offset
    limit: $limit
    where: $whereCondition
  ) {
    id
    title
    published_at
    description
  }
}`;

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

async function listAfriwork(source, post, now = new Date(), timeZone = 'Africa/Addis_Ababa') {
  const pageUrl = new URL(source.url);
  const sectors = pageUrl.searchParams.getAll('sec').map((value) => value.trim()).filter(Boolean);
  if (!sectors.length) throw new Error('Afriwork source URL must include at least one sec filter.');
  const window = localDayBounds(now, timeZone);
  const requestedLimit = Number(source.max_items_per_run || source.maxItemsPerRun || 25);
  const limit = Math.max(1, Math.min(30, Number.isFinite(requestedLimit) ? requestedLimit : 25));
  const payload = {
    operationName: 'GetAllJobs',
    query: AFRIWORK_JOBS_QUERY,
    variables: {
      offset: 0,
      limit,
      orderCondition: { latest_activity_at: 'desc' },
      whereCondition: {
        _and: [
          { approval_status: { _in: ['PUBLISHED', 'REFRESHED'] } },
          { sectors: { sector: { name: { _in: sectors } } } },
          { published_at: { _gte: window.start, _lt: window.end } },
        ],
      },
    },
  };
  const response = await post(AFRIWORK_GRAPHQL_URL, {
    method: 'POST',
    data: JSON.stringify(payload),
    timeoutMs: 12_000,
    maxAttempts: 2,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Origin: pageUrl.origin,
      Referer: `${pageUrl.origin}/`,
      'x-hasura-role': 'anonymous',
    },
  });
  let result;
  try {
    result = JSON.parse(response.data);
  } catch (error) {
    throw new Error(`Afriwork returned invalid GraphQL JSON: ${error.message}`);
  }
  if (Array.isArray(result.errors) && result.errors.length) {
    throw new Error(`Afriwork GraphQL query failed: ${result.errors.map((error) => error.message).join('; ')}`);
  }
  const jobs = result.data && result.data.jobs;
  if (!Array.isArray(jobs)) throw new Error('Afriwork GraphQL response did not contain a jobs array.');
  return jobs.flatMap((job) => {
    if (!job || !job.id || !job.title || !job.published_at) return [];
    const url = new URL(`/jobs/${encodeURIComponent(job.id)}`, pageUrl.origin);
    return [{
      url: url.toString(),
      title: clean(job.title),
      text: clean(cheerio.load(job.description || '').text()),
      publishedAt: job.published_at,
    }];
  });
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

async function listItems(source, { getResponse, get, post, minDelay = MIN_HOST_DELAY_MS, now = new Date(), timeZone } = {}) {
  if (source.type === 'afriwork') {
    if (typeof post !== 'function') throw new Error('Afriwork source requires a POST request adapter.');
    return listAfriwork(source, post, now, timeZone);
  }
  const response = await getResponse(source.url, {
    respectRobots: source.respect_robots !== false && source.respectRobots !== false,
    conditional: true,
    minDelay: Number.isFinite(source.min_request_delay_ms) ? source.min_request_delay_ms : minDelay,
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
        minDelay: Number.isFinite(source.min_request_delay_ms) ? source.min_request_delay_ms : minDelay,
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

export default { listItems, listApi, listAfriwork, listSitemap, pathValue };
