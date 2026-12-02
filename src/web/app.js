const express = require('express');
const crypto = require('crypto');
const path = require('path');
const cfg = require('../config');
const defaultPipeline = require('../jobs/pipeline');
const defaultScheduler = require('../core/scheduler');
const sourceStore = require('../storage/source-store');
const { testSource } = require('../sources/test-source');
const defaultSendPost = require('../integrations/telegram').sendPost;
const publishLog = require('../storage/publish-log-store');
const seenStore = require('../storage/seen-store');
const catalog = require('../storage/job-catalog-store');
const { createJobRecord } = require('../jobs/job-record');
const { buildPost } = require('../presentation/telegram-post');
const { deliverPost } = require('../jobs/post-delivery');
const opportunityStore = require('../storage/opportunity-store');
const { canonicalizeUrl, createJobDedupeKey } = require('../jobs/dedupe');

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const splitLines = (value) => String(value || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
const normalized = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const hash = (value) => crypto.createHash('sha1').update(value).digest('hex').slice(0, 16);

function createApp({
  settings = cfg,
  pipeline = defaultPipeline,
  scheduler = defaultScheduler,
  sendTelegramPost = defaultSendPost,
} = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  app.use(express.static(path.resolve(__dirname, '..', '..', 'public')));

  const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
  const safeEq = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));
  const fails = new Map();

  function auth(req, res, next) {
    const rec = fails.get(req.ip);
    if (rec && rec.count >= 10 && Date.now() - rec.first < 15 * 60 * 1000) {
      return res.status(429).send('Too many failed attempts. Try again later.');
    }
    const [scheme, b64] = (req.headers.authorization || '').split(' ');
    if (scheme === 'Basic' && b64) {
      const decoded = Buffer.from(b64, 'base64').toString();
      const i = decoded.indexOf(':');
      if (i > -1 && safeEq(decoded.slice(0, i), settings.adminUser) && safeEq(decoded.slice(i + 1), settings.adminPassword)) {
        fails.delete(req.ip);
        return next();
      }
    }
    const r = rec && Date.now() - rec.first < 15 * 60 * 1000 ? rec : { count: 0, first: Date.now() };
    r.count++;
    fails.set(req.ip, r);
    res.set('WWW-Authenticate', 'Basic realm="BikatTech Admin"').status(401).send('Authentication required');
  }

  function sameOrigin(req, res, next) {
    const origin = req.headers.origin;
    if (origin) {
      try {
        if (new URL(origin).host !== req.headers.host) return res.status(403).send('Bad origin');
      } catch {
        return res.status(403).send('Bad origin');
      }
    }
    next();
  }

  app.get('/health', async (_req, res) => {
    res.json({ ok: true, uptime: Math.floor(process.uptime()) });
  });

  app.post('/api/tick', (req, res) => {
    const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!settings.tickToken || !safeEq(supplied, settings.tickToken)) return res.status(401).json({ error: 'Unauthorized' });
    scheduler.tick('api-tick').catch((error) => console.error(`API tick failed: ${error.message}`));
    res.status(202).json({ accepted: true });
  });

  app.post('/api/sources/:id/test', auth, async (req, res) => {
    try {
      const source = await sourceStore.get(req.params.id);
      if (!source) return res.status(404).json({ error: 'Source not found' });
      res.json(await testSource(source));
    } catch (error) {
      res.status(422).json({ error: error.message });
    }
  });

  app.get('/admin', auth, async (req, res) => {
    try {
      const last = pipeline.getLastRun();
      const recent = await publishLog.recent(10);
      const msg = req.query.msg ? `<p class="msg ${req.query.ok === '1' ? 'ok' : 'err'}">${esc(req.query.msg)}</p>` : '';
      const entries = recent.length
        ? `<ul>${recent.map((entry) => `<li><b>${esc(entry.title)}</b> — ${esc(entry.status)} (${esc(entry.at)})</li>`).join('')}</ul>`
        : '<p>No published posts recorded yet.</p>';
      res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BikatTech Admin</title>
<style>
 body{font-family:system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;color:#17212b;background:#f5f8fa}
 main{background:#fff;padding:1.5rem;border-radius:12px;box-shadow:0 4px 20px #182b3a12}
 input,textarea{width:100%;box-sizing:border-box;padding:.65rem;font:inherit;border:1px solid #c5d0d9;border-radius:6px}
 textarea{min-height:90px} label{display:block;margin:.8rem 0 .25rem;font-weight:600}
 .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 1rem}
 button{padding:.65rem 1.2rem;font:inherit;border:0;border-radius:6px;background:#229ed9;color:#fff;cursor:pointer;margin-top:1rem}
 button.alt{background:#405565}.msg{padding:.7rem;border-radius:6px}.ok{background:#e3f6e8}.err{background:#fde6e6}
 pre{background:#f4f6f8;padding:.8rem;border-radius:6px;overflow:auto;font-size:.8rem}
 hr{margin:2rem 0;border:0;border-top:1px solid #dce3e8}
 @media(max-width:650px){.grid{grid-template-columns:1fr}main{padding:1rem}}
</style></head><body><main>
<h1>BikatTech channel admin</h1>${msg}
${settings.postingEnabled ? `<h2>Compose a job post</h2>
<p>Posts are formatted using the channel template and saved to the Supabase catalog and publish history.</p>
<form method="post" action="/post">
 <label for="title">Job title *</label><input id="title" name="title" maxlength="180" required>
 <div class="grid">
  <div><label for="company">Company</label><input id="company" name="company" maxlength="160"></div>
  <div><label for="location">Location</label><input id="location" name="location" maxlength="160"></div>
  <div><label for="job_type">Employment type</label><input id="job_type" name="job_type" placeholder="Full-time"></div>
  <div><label for="work_arrangement">Work arrangement</label><input id="work_arrangement" name="work_arrangement" placeholder="Office-based / Hybrid / Remote"></div>
  <div><label for="qualification">Qualification</label><input id="qualification" name="qualification"></div>
  <div><label for="experience">Experience</label><input id="experience" name="experience"></div>
  <div><label for="vacancies">Vacancies</label><input id="vacancies" name="vacancies"></div>
  <div><label for="salary_benefits">Salary &amp; benefits</label><input id="salary_benefits" name="salary_benefits"></div>
  <div><label for="deadline">Application deadline</label><input id="deadline" name="deadline"></div>
  <div><label for="posted_at">Publication date</label><input id="posted_at" name="posted_at" type="date"></div>
 </div>
 <label for="overview">About the job</label><textarea id="overview" name="overview" maxlength="3000"></textarea>
 <label for="requirements">Requirements (one per line)</label><textarea id="requirements" name="requirements"></textarea>
 <label for="responsibilities">Responsibilities (one per line)</label><textarea id="responsibilities" name="responsibilities"></textarea>
 <label for="application_location">Application location</label><textarea id="application_location" name="application_location" maxlength="700"></textarea>
 <label for="apply_instructions">How to apply / instructions</label><textarea id="apply_instructions" name="apply_instructions" maxlength="1000"></textarea>
 <div class="grid">
  <div><label for="apply_url">Direct application URL (optional)</label><input id="apply_url" name="apply_url" type="url" placeholder="https://..."></div>
  <div><label for="job_details_url">Job details URL *</label><input id="job_details_url" name="job_details_url" type="url" required placeholder="https://..."></div>
  <div><label for="emails">Application emails (one per line)</label><textarea id="emails" name="emails"></textarea></div>
  <div><label for="phones">Application phone numbers (one per line)</label><textarea id="phones" name="phones"></textarea></div>
 </div>
 <label for="hashtags">Hashtags (space or comma separated)</label><input id="hashtags" name="hashtags" placeholder="#TechJobs #AddisAbaba">
 <button type="submit">Post job to ${esc(settings.channelId)}</button>
</form>` : settings.dryRun ? '<p>DRY_RUN is active. No listings or Telegram posts are saved.</p>' : '<p>Telegram publishing is disabled. Enable POSTING_ENABLED to use manual posting.</p>'}
<hr><h2>Automation</h2>
<p>Scheduler mode: <b>${esc(settings.schedulerMode)}</b>. ${settings.dryRun ? '<b>DRY_RUN is ON: nothing is saved or sent.</b>' : settings.postingEnabled ? 'Telegram publishing is enabled.' : 'Telegram publishing is disabled.'}</p>
<form method="post" action="/run"><button class="alt" type="submit" ${pipeline.isRunning() ? 'disabled' : ''}>Run scraper now</button></form>
<h3>Last run</h3><pre>${esc(last ? JSON.stringify(last, null, 2) : 'No run yet.')}</pre>
<h3>Recent posts</h3>${entries}
</main></body></html>`);
    } catch (error) {
      res.status(503).send(`Admin data unavailable: ${esc(error.message)}`);
    }
  });

  app.post('/post', auth, sameOrigin, async (req, res) => {
    const back = (ok, message) => res.redirect(`/admin?ok=${ok ? 1 : 0}&msg=${encodeURIComponent(message)}`);
    if (!settings.postingEnabled) return res.status(403).send('Telegram publishing is disabled.');

    const lockOwner = `admin:${process.pid}:${crypto.randomUUID()}`;
    let lockAcquired = false;
    try {
      settings.validate({
        needTelegram: true,
        needGemini: false,
        needAdmin: false,
        needDm: settings.telegramDmEnabled,
        needDatabase: true,
      });
      lockAcquired = await seenStore.acquireAutomationLock(lockOwner);
      if (!lockAcquired) return back(false, 'Automation is running; retry this manual post shortly.');

      const job = {
        title: String(req.body.title || '').trim(),
        company: String(req.body.company || '').trim(),
        location: String(req.body.location || '').trim(),
        job_type: String(req.body.job_type || '').trim(),
        work_arrangement: String(req.body.work_arrangement || '').trim(),
        qualification: String(req.body.qualification || '').trim(),
        experience: String(req.body.experience || '').trim(),
        vacancies: String(req.body.vacancies || '').trim(),
        salary_benefits: String(req.body.salary_benefits || '').trim(),
        deadline: String(req.body.deadline || '').trim(),
        deadline_iso: /^\d{4}-\d{2}-\d{2}$/.test(req.body.deadline || '') ? req.body.deadline : null,
        posted_at: String(req.body.posted_at || '').trim(),
        overview: String(req.body.overview || '').trim(),
        requirements: splitLines(req.body.requirements),
        responsibilities: splitLines(req.body.responsibilities),
        application_location: String(req.body.application_location || '').trim(),
        extra_sections: [],
        hashtags: String(req.body.hashtags || '').split(/[,\s]+/).filter(Boolean),
        apply: {
          method: 'manual',
          emails: splitLines(req.body.emails),
          phones: splitLines(req.body.phones),
          url: String(req.body.apply_url || '').trim(),
          instructions: String(req.body.apply_instructions || '').trim(),
        },
      };
      const detailsUrl = String(req.body.job_details_url || '').trim();
      if (!job.title) return back(false, 'A job title is required.');
      if (!/^https?:\/\/\S+$/i.test(detailsUrl)) return back(false, 'Enter a valid HTTP(S) job details URL.');
      if (job.apply.url && !/^https?:\/\/\S+$/i.test(job.apply.url)) return back(false, 'The direct application URL must use HTTP or HTTPS.');
      if (job.apply.emails.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
        return back(false, 'Check the application email address format.');
      }

      const detail = { url: detailsUrl, source: 'Admin' };
      const record = createJobRecord(job, detail);
      const sourceKey = `u:${hash(detailsUrl)}`;
      const canonicalUrl = canonicalizeUrl(detailsUrl);
      const dedupeKey = createJobDedupeKey({
        title: job.title,
        company: job.company,
        location: job.location,
        applyUrl: job.apply.url,
        sourceUrl: canonicalUrl,
        publishedAt: job.posted_at,
      });
      const canonicalKey = `c:${dedupeKey}`;
      const existing = await seenStore.get(canonicalKey);
      if (existing && existing.status !== 'catalogued') {
        return back(false, 'This job has already been published or processed; duplicate post blocked.');
      }
      const sourceExisting = await seenStore.get(sourceKey);
      if (sourceExisting && ['channel-posting', 'needs_review', 'posted', 'channel-posted-dm-pending'].includes(sourceExisting.status)) {
        return back(false, 'This job details URL has already been posted; duplicate post blocked.');
      }

      const post = buildPost(job, detail, settings.channelHandle);
      const claim = await opportunityStore.claimForPublish({
        sourceUrl: detailsUrl,
        canonicalUrl,
        dedupeKey,
        data: job,
        apply: job.apply,
        deadline: job.deadline_iso,
        extractionMethod: 'manual',
      });
      if (!claim.claimed) return back(false, 'This opportunity is already queued or published.');
      await catalog.upsert(record);
      const delivery = await deliverPost({
        store: seenStore,
        sendPost: sendTelegramPost,
        sourceKey,
        canonicalKey,
        title: job.title,
        sourceUrl: detailsUrl,
        messages: post.messages,
        dmChatId: settings.telegramDmEnabled ? settings.telegramDmChatId : null,
      });
      await opportunityStore.updateStatus(claim.opportunityId, 'published');
      await publishLog.append({
        trigger: 'admin-manual',
        status: delivery.dmError ? 'channel-posted-dm-pending' : 'posted',
        title: job.title,
        company: job.company,
        sourceUrl: detailsUrl,
        messageId: delivery.channelMessage && delivery.channelMessage.message_id,
        channelMessageId: delivery.channelMessage && delivery.channelMessage.message_id,
        dmMessageId: delivery.dmMessage && delivery.dmMessage.message_id,
        dmStatus: settings.telegramDmEnabled ? (delivery.dmError ? 'pending' : 'sent') : 'not-configured',
      });
      return back(true, delivery.dmError
        ? 'Posted to the channel; private delivery is pending retry.'
        : 'Job post sent to the channel.');
    } catch (error) {
      return back(false, `Post failed: ${error.message}`);
    } finally {
      if (lockAcquired) {
        try {
          await seenStore.releaseAutomationLock(lockOwner);
        } catch (error) {
          console.error(`Unable to release manual-post lock: ${error.message}`);
        }
      }
    }
  });

  app.post('/run', auth, sameOrigin, (req, res) => {
    scheduler.tick('manual').catch((error) => console.error(`Manual automation run failed: ${error.message}`));
    res.redirect('/admin?ok=1&msg=' + encodeURIComponent('Scraper started. Refresh in a minute to see the result below.'));
  });

  return app;
}

module.exports = { createApp };
