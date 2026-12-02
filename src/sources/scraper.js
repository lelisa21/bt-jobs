// Fetches listing pages / feeds / public Telegram channels and extracts clean text.
const cheerio = require('cheerio');
const axios = require('axios');
const Parser = require('rss-parser');
const cfg = require('../config');
const { isDirectApplicationUrl } = require('../jobs/application-link');
const { extractPublicationValue } = require('./publication-date');

const UA = 'Mozilla/5.0 (compatible; BikatTechBot/1.0; +https://t.me/bikatTech)';
const rssParser = new Parser({ customFields: { item: [['content:encoded', 'contentEncoded']] } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const APPLY_RE = /\b(?:apply|application|how to apply|submit (?:an? )?(?:application|resume|cv))\b/i;
const APPLY_PATH_RE = /(?:^|\/)(?:job[-_])?(?:application|apply)(?:\/|$)/i;
const NOT_APPLY_PATH_RE = /\/(?:login|signin|signup|register|career(?:-guide)?|help|faq)(?:\/|$)/i;
const BAD_PATH = /\/(login|signin|signup|register|about|contact|privacy|terms|category|categories|tag|tags|page|blog|faq|pricing|employers?|companies|company)(\/|$|\?)/i;

async function get(url) {
  try {
    const response = await axios.get(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en', Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
      timeout: 25000,
      maxRedirects: 5,
      responseType: 'text',
    });
    return response.data;
  } catch (error) {
    const status = error.response && error.response.status;
    throw new Error(`${status ? `HTTP ${status}` : error.message} for ${url}`, { cause: error });
  }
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
    const title = clean($a.text()).replace(/\n/g, ' ');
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
  const body = await get(source.url);
  const type = source.type || (/<(rss|feed)[\s>]/i.test(body.slice(0, 2000)) ? 'rss' : 'html');
  if (type === 'rss') return listRss(source, body);
  if (type === 'telegram') return listTelegram(source, body);
  return listHtml(source, cheerio.load(body));
}

/* ---------- detail pages ---------- */

function candidatesFrom($, base, text) {
  const out = new Set();
  const addUrl = (label, href) => {
    const url = absolute(href, base);
    if (url && isDirectApplicationUrl(url.href, base, label)) {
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
    if (/^mailto:/i.test(href)) out.add(`email -> ${href.replace(/^mailto:/i, '').split('?')[0]}`);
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
  for (const e of text.match(EMAIL_RE) || []) out.add(`email -> ${e}`);
  return [...out];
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

async function fetchDetail(source, item) {
  // Telegram posts (and feeds without a reachable page) already carry their text.
  if (source.type === 'telegram') {
    return {
      source: source.name,
      url: item.url,
      title: item.title,
      text: item.text,
      candidates: item.candidates || [],
      publishedAt: item.publishedAt || null,
    };
  }
  let html;
  try {
    html = await get(item.url);
  } catch (err) {
    if (item.text) {
      return {
        source: source.name,
        url: item.url,
        title: item.title,
        text: item.text,
        candidates: [],
        publishedAt: item.publishedAt || extractPublicationValue(item.text),
      };
    }
    throw err;
  }
  const $ = cheerio.load(html);
  const jobPosting = findJobPosting($, item.url);
  const fullText = clean($('body').text());
  const publishedAt = jobPosting && jobPosting.publishedAt ||
    $('meta[property="article:published_time"], meta[name="datePublished"], meta[itemprop="datePosted"]').first().attr('content') ||
    $('time[itemprop="datePosted"][datetime], time[pubdate][datetime], time[class*="publish"][datetime]').first().attr('datetime') ||
    item.publishedAt ||
    extractPublicationValue(fullText);
  const title =
    clean($('h1').first().text()) ||
    $('meta[property="og:title"]').attr('content') ||
    clean($('title').text()) ||
    item.title;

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
  const candidates = candidatesFrom($full, item.url, text);
  if (jobPosting && jobPosting.applicationUrl) {
    const application = absolute(jobPosting.applicationUrl, item.url);
    if (application) candidates.unshift(`"Structured application URL" -> ${application}`);
  }
  return {
    source: source.name,
    url: item.url,
    title: clean(title).replace(/\n/g, ' '),
    text: text.length > 150 ? text : clean(item.text || text),
    candidates,
    jobPosting,
    publishedAt: publishedAt || null,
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

module.exports = { listItems, fetchDetail, loadSources, sleep };
