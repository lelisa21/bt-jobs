import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import sourceHttpModule from '../src/sources/source-http.js';
const { request } = sourceHttpModule;
import scraperModule from '../src/sources/scraper.js';
const { getResponse, robotsAllowed, resolveApplicationCandidates, candidatesFrom, listApi, listAfriwork, listSitemap, listItems, fetchDetail } = scraperModule;
import indexModule from '../src/extractors/index.js';
const { extractGeneral } = indexModule;
import telegramPostModule from '../src/presentation/telegram-post.js';
const { buildPost } = telegramPostModule;

test('API adapter maps configured nested paths into listing records', () => {
  const source = {
    url: 'https://api.example/jobs',
    config: { itemsPath: 'data.jobs', urlPath: 'links.detail', titlePath: 'position', textPath: 'summary', applyUrlPath: 'links.apply' },
  };
  const records = listApi(source, JSON.stringify({ data: { jobs: [{ position: 'Backend Engineer', summary: 'Build APIs', links: { detail: '/jobs/42', apply: '/apply/42' } }] } }));
  assert.equal(records.length, 1);
  assert.equal(records[0].title, 'Backend Engineer');
  assert.equal(records[0].url, 'https://api.example/jobs/42');
  assert.deepEqual(records[0].candidates, ['"API application URL" -> https://api.example/apply/42']);
});

test('Afriwork adapter queries only selected sectors and today, then maps records to job detail URLs', async () => {
  const source = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sources.json'), 'utf8'))
    .find((definition) => definition.name === 'afriwork');
  const now = new Date('2026-12-12T06:30:00.000Z');
  let requestUrl;
  let requestOptions;
  const items = await listAfriwork(source, async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return {
      data: JSON.stringify({ data: { jobs: [
        {
          id: 'public-job-id',
          title: 'Data Engineer',
          published_at: '2026-12-12T06:00:00.000Z',
          description: '<p>Build data systems</p>',
        },
        { id: 'missing-date', title: 'Undated Role', published_at: null },
      ] } }),
    };
  }, now, 'Africa/Addis_Ababa');

  assert.equal(requestUrl, 'https://api.afriworket.com/v1/graphql');
  assert.equal(requestOptions.method, 'POST');
  assert.equal(requestOptions.headers['x-hasura-role'], 'anonymous');
  assert.equal(requestOptions.headers.Authorization, undefined);
  assert.deepEqual(items, [{
    url: 'https://afriworket.com/jobs/public-job-id',
    title: 'Data Engineer',
    text: 'Build data systems',
    publishedAt: '2026-12-12T06:00:00.000Z',
  }]);

  const payload = JSON.parse(requestOptions.data);
  assert.equal(payload.operationName, 'GetAllJobs');
  assert.deepEqual(payload.variables.whereCondition._and[1], {
    sectors: { sector: { name: { _in: [
      'Software Engineering & Development',
      'Data Science & Analytics',
      'Information Technology',
    ] } } },
  });
  assert.deepEqual(payload.variables.whereCondition._and[2], {
    published_at: { _gte: '2026-12-11T21:00:00.000Z', _lt: '2026-12-12T21:00:00.000Z' },
  });
  assert.equal(payload.variables.limit, 25);
});

test('source HTTP adapter sends bounded JSON POST bodies', async (t) => {
  let received;
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      received = { method: request.method, body: Buffer.concat(chunks).toString() };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const result = await request(`http://127.0.0.1:${server.address().port}/graphql`, {
    'Content-Type': 'application/json',
  }, {
    method: 'POST',
    data: JSON.stringify({ query: 'query Example { ok }' }),
    respectRobots: false,
    minDelay: 0,
    timeoutMs: 2000,
    maxAttempts: 1,
  });

  assert.equal(received.method, 'POST');
  assert.deepEqual(JSON.parse(received.body), { query: 'query Example { ok }' });
  assert.deepEqual(JSON.parse(result.data), { ok: true });
});

test('Afriwork listing publication timestamp takes precedence over detail-page creation metadata', async () => {
  const listingDate = '2026-12-12T06:00:00.000Z';
  const detail = await fetchDetail({
    name: 'afriwork',
    type: 'afriwork',
    url: 'https://afriworket.com/jobs',
    respect_robots: true,
    resolve_original_source: false,
    resolve_application_links: false,
  }, {
    url: 'https://afriworket.com/jobs/public-job-id',
    title: 'Data Engineer',
    publishedAt: listingDate,
    text: '',
  }, {
    fetchPage: async (url) => ({
      url,
      data: '<html><head><meta name="datePublished" content="2026-12-11T17:09:29Z"></head><body><h1>Data Engineer</h1><main><p>Build and maintain data systems for software engineering teams.</p></main></body></html>',
    }),
  });

  assert.equal(detail.publishedAt, listingDate);
  assert.equal(detail.url, 'https://afriworket.com/jobs/public-job-id');
  assert.match(detail.text, /data systems/);
});

test('sitemap adapter extracts matching locations and last-modified dates', () => {
  const xml = '<urlset><url><loc>https://jobs.example/jobs/1</loc><lastmod>2026-11-20</lastmod></url><url><loc>https://jobs.example/about</loc></url></urlset>';
  const records = listSitemap({ url: 'https://jobs.example/sitemap.xml', linkPattern: '^/jobs/' }, xml);
  assert.equal(records.length, 1);
  assert.equal(records[0].url, 'https://jobs.example/jobs/1');
  assert.equal(records[0].publishedAt, '2026-11-20');
});

test('EthioJobs selectors keep the full job title instead of card badges', async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<div class="job-card-item-container">
      <a href="/job/abc123-title">New</a>
      <a href="/job/abc123-title">Senior Software Engineer</a>
    </div><a href="/virtual-job-fair/example">Technology Job Fair</a>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const source = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sources.json'), 'utf8'))
    .find((definition) => definition.name === 'ethiojobs');
  const items = await listItems({
    ...source,
    url: `http://127.0.0.1:${server.address().port}/jobs`,
    respect_robots: false,
    min_request_delay_ms: 0,
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Senior Software Engineer');
  assert.match(items[0].url, /\/job\/abc123-title$/);
});

test('structured Event data leads category extraction ahead of generic page text', async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<html><head><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Event', name: 'Technology Workshop',
      description: 'Hands-on developer workshop.', startDate: '2027-04-20T10:00:00+03:00',
      endDate: '2027-04-20T16:00:00+03:00', eventAttendanceMode: 'https://schema.org/OnlineEventAttendanceMode',
      organizer: { '@type': 'Organization', name: 'Example Community' },
      location: { '@type': 'VirtualLocation', url: 'https://example.org/attend' },
      offers: { url: 'https://example.org/register' },
    })}</script></head><body><h1>Unstructured fallback title</h1><main>Generic page copy.</main></body></html>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const url = `http://127.0.0.1:${server.address().port}/event-${Date.now()}`;
  const detail = await fetchDetail({ name: 'fixture', type: 'html', respect_robots: false, resolve_application_links: false, min_request_delay_ms: 0 }, { url, title: 'Listing title' });
  const opportunity = extractGeneral(detail, 'event');
  assert.equal(opportunity.title, 'Technology Workshop');
  assert.equal(opportunity.organisation, 'Example Community');
  assert.equal(opportunity.location, 'Online');
  assert.equal(opportunity.apply.url, 'https://example.org/register');
});

test('robots rules honor longest matching allow or disallow rule', () => {
  const robots = `User-agent: *\nDisallow: /private\nAllow: /private/public`;
  assert.equal(robotsAllowed(robots, '/private/profile'), false);
  assert.equal(robotsAllowed(robots, '/private/public/page'), true);
  assert.equal(robotsAllowed(robots, '/jobs'), true);
});

test('application redirects resolve to the final direct destination', async () => {
  const candidates = ['"Apply Now" -> https://jobs.example/apply/123'];
  const result = await resolveApplicationCandidates(candidates, 'https://jobs.example/job/123', {
    robotsFn: async () => ({ status: 404, body: '' }),
    requestFn: async () => ({
      status: 200,
      request: { _redirectable: { _currentUrl: 'https://forms.example/apply/123?source=jobs' } },
    }),
  });
  assert.deepEqual(result, ['"Apply Now" -> https://forms.example/apply/123?source=jobs']);
});

test('follows matching original-source listings recursively and links to the terminal source', async () => {
  const firstUrl = 'https://ethiotechjobs.example/jobs/engineer';
  const secondUrl = 'https://ethiojobs.example/job/engineer';
  const originalUrl = 'https://company.example/careers/senior-software-engineer';
  const pages = new Map([
    [firstUrl, `<main><h1>Senior Software Engineer</h1>
      <p>Technology role building production software services for a growing engineering team.</p>
      <a href="${secondUrl}">Apply on EthioJobs</a></main>`],
    [secondUrl, `<main><h1>Senior Software Engineer</h1>
      <p>Original listing for a senior software engineer working on backend systems and cloud services.</p>
      <a href="${originalUrl}">View original posting</a></main>`],
    [originalUrl, `<main><h1>Senior Software Engineer</h1>
      <p>Join our engineering team to design, build, and maintain software services used by customers.</p>
      <a href="https://company.example/apply/engineer">Apply Here</a></main>`],
  ]);
  const fetched = [];
  const fetchOptions = [];
  const detail = await fetchDetail({
    name: 'ethiotechjobs',
    type: 'html',
    url: 'https://ethiotechjobs.example/',
    respect_robots: false,
    headers: { Authorization: 'source-token' },
    resolve_application_links: false,
    resolve_original_source: true,
  }, { url: firstUrl, title: 'Senior Software Engineer' }, {
    fetchPage: async (url, options) => {
      fetched.push(url);
      fetchOptions.push(options);
      if (!pages.has(url)) throw new Error(`Unexpected fixture URL: ${url}`);
      return { data: pages.get(url), url };
    },
    traceOriginalSource: true,
  });

  assert.deepEqual(fetched, [firstUrl, secondUrl, originalUrl]);
  assert.equal(detail.url, originalUrl);
  assert.equal(detail.source, 'company.example');
  assert.equal(detail.titleObserved, true);
  assert.equal(detail.sourceResolution.status, 'resolved');
  assert.deepEqual(detail.sourceResolution.steps.map(({ fromUrl, candidateUrl, outcome }) => ({
    fromUrl,
    candidateUrl,
    outcome,
  })), [
    { fromUrl: firstUrl, candidateUrl: secondUrl, outcome: 'followed' },
    { fromUrl: secondUrl, candidateUrl: originalUrl, outcome: 'followed' },
    { fromUrl: originalUrl, candidateUrl: undefined, outcome: 'no_candidate' },
  ]);
  assert.match(detail.text, /Join our engineering team/);
  assert.deepEqual(fetchOptions.slice(1).map(({ respectRobots, headers, timeoutMs, maxAttempts }) => ({
    respectRobots,
    headers,
    timeoutMs,
    maxAttempts,
  })), [
    { respectRobots: true, headers: {}, timeoutMs: 12_000, maxAttempts: 1 },
    { respectRobots: true, headers: {}, timeoutMs: 12_000, maxAttempts: 1 },
  ]);
  const post = buildPost({ title: detail.title, apply: {} }, detail);
  const buttons = post.messages.flatMap((message) => message.buttons?.inline_keyboard?.[0] || []);
  assert.equal(buttons.find((button) => button.text === 'View Details').url, originalUrl);
});

test('does not replace a source with a form or a different job listing', async () => {
  const listingUrl = 'https://ethiotechjobs.example/jobs/engineer';
  const unrelatedUrl = 'https://ethiojobs.example/job/other';
  const pages = new Map([
    [listingUrl, `<main><h1>Senior Software Engineer</h1>
      <p>Technology role building production software services for a growing engineering team.</p>
      <a href="https://forms.gle/example">Application form</a>
      <a href="${unrelatedUrl}">Apply on EthioJobs</a></main>`],
    [unrelatedUrl, '<main><h1>Finance Manager</h1><p>Accounting and budgeting role.</p></main>'],
  ]);
  const fetched = [];
  const detail = await fetchDetail({
    name: 'ethiotechjobs',
    type: 'html',
    url: 'https://ethiotechjobs.example/',
    respect_robots: false,
    resolve_application_links: false,
    resolve_original_source: true,
  }, { url: listingUrl, title: 'Senior Software Engineer' }, {
    fetchPage: async (url) => {
      fetched.push(url);
      return { data: pages.get(url), url };
    },
    traceOriginalSource: true,
  });

  assert.deepEqual(fetched, [listingUrl, unrelatedUrl]);
  assert.equal(detail.url, listingUrl);
  assert.equal(detail.source, 'ethiotechjobs');
  assert.equal(detail.sourceResolution.status, 'title_mismatch');
  assert.equal(detail.sourceResolution.steps[0].candidateUrl, unrelatedUrl);
});

test('does not trust an inherited title to validate an original-source page', async () => {
  const listingUrl = 'https://board.example/jobs/software-engineer';
  const candidateUrl = 'https://company.example/job/software-engineer';
  const detail = await fetchDetail({
    name: 'board',
    type: 'html',
    url: 'https://board.example/jobs',
    respect_robots: false,
    resolve_original_source: true,
  }, { url: listingUrl, title: 'Software Engineer' }, {
    fetchPage: async (url) => ({
      data: url === listingUrl
        ? `<main><h1>Software Engineer</h1><p>${'Build software services. '.repeat(8)}</p><a href="${candidateUrl}">View original posting</a></main>`
        : '<main><p>Content is rendered by the site application.</p></main>',
      url,
    }),
    traceOriginalSource: true,
  });

  assert.equal(detail.url, listingUrl);
  assert.equal(detail.title, 'Software Engineer');
  assert.equal(detail.titleObserved, true);
  assert.equal(detail.sourceResolution.status, 'title_unverified');
  assert.equal(detail.sourceResolution.steps[0].candidateUrl, candidateUrl);
});

test('caps original-source traversal at three hops', async () => {
  const urls = Array.from({ length: 5 }, (_, index) => `https://source${index}.example/jobs/software-engineer`);
  const pages = new Map(urls.map((url, index) => [url, `<main><h1>Software Engineer</h1>
    <p>Build and maintain software systems for the engineering team.</p>
    ${urls[index + 1] ? `<a href="${urls[index + 1]}">Apply on Source ${index + 1}</a>` : ''}</main>`]));
  const fetched = [];
  const detail = await fetchDetail({
    name: 'ethiotechjobs',
    type: 'html',
    url: 'https://ethiotechjobs.example/',
    respect_robots: false,
    resolve_application_links: false,
  }, { url: urls[0], title: 'Software Engineer' }, {
    fetchPage: async (url) => {
      fetched.push(url);
      return { data: pages.get(url), url };
    },
  });

  assert.equal(fetched.length, 4);
  assert.equal(detail.url, urls[3]);
});

test('application contact extraction ranks apply-section email and excludes site support contacts', () => {
  const html = `<main>
    <p>Contact the site at help@jobs.example for technical support.</p>
    <h2>How to Apply</h2>
    <p>Send your CV to dev [at] company [dot] org</p>
    <a href="mailto:apply@company.org?subject=Senior%20Developer">Email your application</a>
    <a href="mailto:support@company.org">Support</a>
  </main>`;
  const candidates = candidatesFrom(cheerio.load(html), 'https://jobs.example/listing/1', 'How to Apply\nSend your CV to dev [at] company [dot] org');
  assert.deepEqual(candidates.filter((candidate) => candidate.startsWith('email ->')), [
    'email -> apply@company.org; subject -> Senior Developer',
    'email -> dev@company.org',
  ]);
});

test('fetch retries a transient server error and revalidates cached content with ETag', async (t) => {
  let requests = 0;
  let sawConditional = false;
  const server = http.createServer((request, response) => {
    requests++;
    if (request.headers['if-none-match'] === '"fixture-v1"') {
      sawConditional = true;
      response.writeHead(304);
      response.end();
      return;
    }
    if (requests === 1) {
      response.writeHead(503, { 'retry-after': '0' });
      response.end('try again');
      return;
    }
    response.writeHead(200, { etag: '"fixture-v1"', 'content-type': 'text/plain' });
    response.end('fixture page');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const url = `http://127.0.0.1:${server.address().port}/listing-${Date.now()}`;

  const first = await getResponse(url, { respectRobots: false, conditional: true, minDelay: 0 });
  const second = await getResponse(url, { respectRobots: false, conditional: true, minDelay: 0 });

  assert.equal(first.data, 'fixture page');
  assert.equal(first.unchanged, false);
  assert.equal(second.data, 'fixture page');
  assert.equal(second.unchanged, true);
  assert.equal(sawConditional, true);
  assert.equal(requests, 3);
});
