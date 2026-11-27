// Usage:
//   npm run test-source -- geezjobs          -> list links + show extracted text of the first listing
//   npm run test-source -- geezjobs --ai     -> also run Gemini and print the finished post (nothing is sent)
const cfg = require('../src/config');
const { listItems, fetchDetail, loadSources } = require('../src/sources/scraper');

(async () => {
  const [name, flag] = process.argv.slice(2);
  const sources = loadSources();
  if (!name) return console.log('Sources:', sources.map((s) => s.name).join(', ') || '(none)');
  const all = require('fs').existsSync(cfg.sourcesFile) ? JSON.parse(require('fs').readFileSync(cfg.sourcesFile, 'utf8')) : [];
  const src = all.find((s) => s.name === name) || sources.find((s) => s.name === name);
  if (!src) return console.log(`No source named "${name}"`);

  const items = await listItems(src);
  console.log(`\n${items.length} links found on ${src.url}`);
  items.slice(0, 10).forEach((i) => console.log(' -', i.title || '(no title)', '\n    ', i.url));
  if (!items.length) return console.log('\nNothing found. Set "linkSelector" / "linkPattern" for this source in sources.json (the site may also render its list with JavaScript).');

  const d = await fetchDetail(src, items[0]);
  console.log('\n=== First listing ===\nTitle:', d.title, '\nText length:', d.text.length, '\nCandidates:', d.candidates, '\n--- text preview ---\n' + d.text.slice(0, 1200));

  if (flag === '--ai') {
    cfg.validate({ needTelegram: false, needAdmin: false });
    const { extractJob } = require('../src/integrations/gemini');
    const { buildPost } = require('../src/presentation/telegram-post');
    const job = await extractJob(d);
    console.log('\n=== Gemini JSON ===\n', JSON.stringify(job, null, 2));
    if (job.is_relevant && job.title) {
      const { text, buttons } = buildPost(job, d, cfg.channelHandle);
      console.log('\n=== Telegram post ===\n' + text + '\n' + JSON.stringify(buttons || null));
    } else console.log('\nNot relevant:', job.reason);
  }
})().catch((e) => { console.error(e); process.exit(1); });
