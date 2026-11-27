const express = require('express');
const crypto = require('crypto');
const path = require('path');
const cfg = require('../config');
const defaultPipeline = require('../jobs/pipeline');
const defaultSendPost = require('../integrations/telegram').sendPost;
const publishLog = require('../storage/publish-log-store');

function createApp({
  settings = cfg,
  pipeline = defaultPipeline,
  sendTelegramPost = defaultSendPost,
} = {}) {
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.urlencoded({ extended: false, limit: '64kb' }));
app.use(express.static(path.resolve(__dirname, '..', '..', 'public')));

/* ---------- auth (HTTP Basic + failed-attempt throttle) ---------- */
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

// Basic-auth credentials are sent automatically by browsers, so block cross-site form posts.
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

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* ---------- routes ---------- */
app.get('/health', (_req, res) => res.json({
  ok: true,
  running: pipeline.isRunning(),
  publishingEnabled: settings.postingEnabled,
  dryRun: settings.dryRun,
  channel: settings.channelId,
  recentPublishes: publishLog.recent(10),
}));

app.get('/admin', auth, (req, res) => {
  const last = pipeline.getLastRun();
  const msg = req.query.msg ? `<p class="msg ${req.query.ok === '1' ? 'ok' : 'err'}">${esc(req.query.msg)}</p>` : '';
  res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BikatTech Admin</title>
<style>
 body{font-family:system-ui,sans-serif;max-width:680px;margin:2rem auto;padding:0 1rem;color:#1a1a1a}
 textarea,input[type=text],input[type=url]{width:100%;box-sizing:border-box;padding:.6rem;font:inherit;border:1px solid #bbb;border-radius:6px}
 textarea{min-height:240px} label{display:block;margin:.8rem 0 .25rem;font-weight:600}
 button{padding:.6rem 1.2rem;font:inherit;border:0;border-radius:6px;background:#229ed9;color:#fff;cursor:pointer;margin-top:1rem}
 button.alt{background:#555} .msg{padding:.6rem .8rem;border-radius:6px} .ok{background:#e3f6e8} .err{background:#fde6e6}
 pre{background:#f4f4f4;padding:.8rem;border-radius:6px;overflow:auto;font-size:.8rem} hr{margin:2rem 0}
</style></head><body>
<h1>BikatTech channel</h1>${msg}
${settings.postingEnabled ? `<h2>Send a custom post</h2>
<form method="post" action="/post">
 <label for="text">Message (posted instantly to ${esc(settings.channelId)})</label>
 <textarea id="text" name="text" maxlength="4096" required></textarea>
 <label for="btn_text">Optional button label</label>
 <input type="text" id="btn_text" name="btn_text" placeholder="Apply 👉 Here">
 <label for="btn_url">Optional button link</label>
 <input type="url" id="btn_url" name="btn_url" placeholder="https://...">
 <label><input type="checkbox" name="html" value="1"> Use Telegram HTML formatting (&lt;b&gt;, &lt;i&gt;, &lt;a href&gt;)</label>
 <button type="submit">Post now</button>
</form>` : settings.dryRun ? '<p>DRY_RUN is active. No catalog data or Telegram posts will be saved.</p>' : '<p>Catalog-only mode is active; Telegram publishing is disabled.</p>'}
<hr>
<h2>Automation</h2>
<p>Checks every ${esc(settings.intervalHours)} hour(s). ${settings.dryRun ? '<b>DRY_RUN is ON: nothing is saved or sent.</b>' : settings.postingEnabled ? 'Telegram publishing is enabled.' : 'Catalog-only mode is active; Telegram publishing is disabled.'}</p>
<form method="post" action="/run"><button class="alt" type="submit" ${pipeline.isRunning() ? 'disabled' : ''}>Run scraper now</button></form>
<h3>Last run</h3><pre>${esc(last ? JSON.stringify(last, null, 2) : 'No run yet.')}</pre>
</body></html>`);
});

app.post('/post', auth, sameOrigin, async (req, res) => {
  if (!settings.postingEnabled) return res.status(403).send('Telegram publishing is disabled.');
  const text = String(req.body.text || '').trim();
  const back = (ok, msg) => res.redirect(`/admin?ok=${ok ? 1 : 0}&msg=${encodeURIComponent(msg)}`);
  if (!text) return back(false, 'Message is empty.');
  if (text.length > 4096) return back(false, 'Message is longer than 4096 characters.');
  try {
    const btnUrl = String(req.body.btn_url || '').trim();
    const btnText = String(req.body.btn_text || '').trim() || 'Open 👉';
    const buttons = /^https?:\/\//i.test(btnUrl) ? { inline_keyboard: [[{ text: btnText, url: btnUrl }]] } : undefined;
    await sendTelegramPost({ text, buttons, html: req.body.html === '1' });
    back(true, 'Posted to the channel.');
  } catch (err) {
    back(false, `Failed: ${err.message}`);
  }
});

app.post('/run', auth, sameOrigin, (req, res) => {
  pipeline.runOnce('manual').catch((e) => console.error(e));
  res.redirect('/admin?ok=1&msg=' + encodeURIComponent('Scraper started. Refresh in a minute to see the result below.'));
});

return app;
}

module.exports = { createApp };
