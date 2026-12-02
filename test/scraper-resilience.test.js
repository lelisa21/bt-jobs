const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const cheerio = require('cheerio');
const { getResponse, robotsAllowed, resolveApplicationCandidates, candidatesFrom, listApi, listSitemap, fetchDetail } = require('../src/sources/scraper');
const { extractGeneral } = require('../src/extractors');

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

test('sitemap adapter extracts matching locations and last-modified dates', () => {
  const xml = '<urlset><url><loc>https://jobs.example/jobs/1</loc><lastmod>2026-11-20</lastmod></url><url><loc>https://jobs.example/about</loc></url></urlset>';
  const records = listSitemap({ url: 'https://jobs.example/sitemap.xml', linkPattern: '^/jobs/' }, xml);
  assert.equal(records.length, 1);
  assert.equal(records[0].url, 'https://jobs.example/jobs/1');
  assert.equal(records[0].publishedAt, '2026-11-20');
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
