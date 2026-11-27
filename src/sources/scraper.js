// Fetches listing pages / feeds / public Telegram channels and extracts clean text.
const cheerio = require('cheerio');
const cfg = require('../config');

const UA = 'Mozilla/5.0 (compatible; BikatTechBot/1.0; +https://t.me/bikatTech)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const APPLY_RE = /apply|application|how to apply|submit|register|careers?/i;
const BAD_PATH = /\/(login|signin|signup|register|about|contact|privacy|terms|category|categories|tag|tags|page|blog|faq|pricing|employers?|companies|company)(\/|$|\?)/i;

async function get(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en', Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    signal: AbortSignal.timeout(25000),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

const clean = (s) =>
  (s || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const host = (h) => h.replace(/^www\./, '');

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
    const title = clean($a.text()).replace(/\n/g, ' ').slice(0, 200);
    const p = u.pathname + u.search;
    if (pattern) {
      if (!pattern.test(p)) return;
    } else if (p === '/' || BAD_PATH.test(p) || title.length < 12) {
      return;
    }
    if (u.toString() === absolute(source.url, source.url)?.toString()) return;
    if (!out.has(u.toString())) out.set(u.toString(), { url: u.toString(), title });
  });
  return [...out.values()];
}

function listRss(source, xml) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const items = [];
  $('item, entry').each((_, el) => {
    const $el = $(el);
    const link = clean($el.find('link').first().text()) || $el.find('link').first().attr('href');
    const u = link && absolute(link, source.url);
    if (!u) return;
    const raw = $el.find('content\\:encoded, content, description, summary').first().text();
    const text = clean(cheerio.load(`<div>${raw}</div>`)('div').text());
    items.push({ url: u.toString(), title: clean($el.find('title').first().text()), text });
  });
  return items;
}

function listTelegram(source, html) {
  const m = source.url.match(/t\.me\/(?:s\/)?([A-Za-z0-9_]+)/);
  if (!m) throw new Error(`Bad telegram url: ${source.url}`);
  const $ = cheerio.load(html);
  const items = [];
  $('.tgme_widget_message[data-post]').each((_, el) => {
    const post = $(el).attr('data-post'); // channel/123
    const $t = $(el).find('.tgme_widget_message_text').first();
    if (!post || !$t.length) return;
    $t.find('br').replaceWith('\n');
    const links = $t.find('a[href]').map((__, a) => $(a).attr('href')).get().filter((h) => /^https?:/.test(h));
    const text = clean($t.text());
    items.push({
      url: `https://t.me/${post}`,
      title: (text.split('\n').find((l) => l.trim()) || '').slice(0, 120),
      text,
      candidates: links.map((l) => `link -> ${l}`),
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
  $('a[href]').each((_, a) => {
    const href = $(a).attr('href') || '';
    const label = clean($(a).text()).replace(/\n/g, ' ').slice(0, 80);
    if (/^mailto:/i.test(href)) out.add(`email -> ${href.replace(/^mailto:/i, '').split('?')[0]}`);
    else if (/^tel:/i.test(href)) out.add(`phone -> ${href.replace(/^tel:/i, '')}`);
    else if (APPLY_RE.test(label) || /apply/i.test(href)) {
      const u = absolute(href, base);
      if (u) out.add(`"${label}" -> ${u}`);
    }
  });
  for (const e of text.match(EMAIL_RE) || []) out.add(`email -> ${e}`);
  return [...out].slice(0, 15);
}

async function fetchDetail(source, item) {
  // Telegram posts (and feeds without a reachable page) already carry their text.
  if (source.type === 'telegram') {
    return { source: source.name, url: item.url, title: item.title, text: item.text, candidates: item.candidates || [] };
  }
  let html;
  try {
    html = await get(item.url);
  } catch (err) {
    if (item.text) return { source: source.name, url: item.url, title: item.title, text: item.text, candidates: [] };
    throw err;
  }
  const $ = cheerio.load(html);
  const title =
    clean($('h1').first().text()) ||
    $('meta[property="og:title"]').attr('content') ||
    clean($('title').text()) ||
    item.title;

  $('script, style, noscript, svg, nav, header, footer, aside, form, iframe').remove();
  $('br').replaceWith('\n');
  $('li').prepend('- ');
  $('p, li, h1, h2, h3, h4, h5, h6, tr, div').append('\n');

  const $root = source.contentSelector && $(source.contentSelector).length
    ? $(source.contentSelector).first()
    : $('main').length ? $('main').first() : $('article').length ? $('article').first() : $('body');
  const text = clean($root.text()).slice(0, 9000);

  // candidates are read from the full DOM before removal would hide footers etc.
  const $full = cheerio.load(html);
  return {
    source: source.name,
    url: item.url,
    title: clean(title).replace(/\n/g, ' ').slice(0, 200),
    text: text.length > 150 ? text : clean(item.text || text),
    candidates: candidatesFrom($full, item.url, text),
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
