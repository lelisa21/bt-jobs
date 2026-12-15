import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import scraperModule from '../src/sources/scraper.js';
const { fetchDetail } = scraperModule;

test('discovers direct apply links and excludes unrelated career-guide links', async (t) => {
  const html = `<!doctype html>
    <html><head>
      <script type="application/ld+json">
        {"@type":"JobPosting","title":"Software Developer","applicationUrl":"https://apply.example/form/123"}
      </script>
    </head><body><main><div class="lg:col-span-8">
      <h1>Software Developer</h1>
      <p>Build and maintain software services with the engineering team. This role requires experience shipping production applications.</p>
      <a href="/career-guide">Career Guide</a>
      <a href="/me/applications">Apply on EthioTechJobs</a>
      <a href="/job-application/123">Apply Here</a>
      <button data-apply-url="https://forms.example/apply/123">Application form</button>
      <p>Apply online at https://plain.example/forms/123</p>
    </div><aside>UNRELATED SIDEBAR JOB THAT MUST NOT ENTER THE POST</aside></main></body></html>`;
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address();
  const detail = await fetchDetail(
    { name: 'fixture', respect_robots: false, resolve_application_links: false, min_request_delay_ms: 0 },
    { url: `http://127.0.0.1:${address.port}/job/123`, title: 'Software Developer' }
  );

  assert.ok(detail.candidates.some((candidate) => candidate.includes('https://apply.example/form/123')));
  assert.ok(detail.candidates.some((candidate) => candidate.includes('/job-application/123')));
  assert.ok(detail.candidates.some((candidate) => candidate.includes('https://forms.example/apply/123')));
  assert.ok(detail.candidates.some((candidate) => candidate.includes('https://plain.example/forms/123')));
  assert.ok(!detail.candidates.some((candidate) => candidate.includes('career-guide')));
  assert.ok(!detail.candidates.some((candidate) => candidate.includes('/me/applications')));
  assert.ok(!detail.text.includes('UNRELATED SIDEBAR JOB'));
});
