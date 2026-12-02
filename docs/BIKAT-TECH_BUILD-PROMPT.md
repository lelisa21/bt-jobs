# BikatTech Opportunities Platform — Build Prompt


## 1. Role and mission

You are a senior full-stack engineer. You are upgrading an **existing** Node.js project (`bikattech-bot`) into a **fully automated technology opportunities aggregation and publishing platform** for the BikatTech Telegram channel(s).

**Product goal:** The owner goes to sleep. While asleep, the system visits trusted sources, discovers new technology opportunities, extracts and validates them, filters out irrelevant content, formats them in the BikatTech style, finds the correct application destination, publishes to the right Telegram channel, and records everything. The owner wakes up to published posts. The owner's job is managing sources and settings through a website, not collecting or formatting content.

**Hard rules**

1. **The core pipeline must work with zero AI.** AI (Gemini / OpenRouter free models) is an optional enhancement behind a feature flag. If AI is missing, rate-limited, or out of quota, nothing breaks and nothing is skipped.
2. **Do not rewrite working code.** Keep and extend the modules listed as "KEEP" in Section 3. Replace only what Section 4 says is broken.
3. **Cost-minimal.** Target one small always-on container plus the existing Supabase free tier. No paid APIs required.
4. **Quality over volume.** A wrong or duplicate post damages the channel more than a missed one. When uncertain, reject and log the reason; never publish.
5. **Responsible scraping:** honour robots.txt, identify the bot with a User-Agent, rate-limit per host, cache with ETag / If-Modified-Since, keep source attribution in the database (not necessarily in the public post).

Before writing code, run `npm ci && npm test` and confirm all tests pass (they currently do: 13/13 once dependencies are installed). Then confirm your understanding of Section 3 against the actual code and tell me about any disagreement.

---

## 2. Current system (what exists today)

Stack: Node ≥ 20, Express 4, cheerio, axios, rss-parser, grammy (Telegram), Supabase (Postgres via `@supabase/supabase-js`), node-cron, optional `@google/genai` + OpenRouter. Frontend: static `public/` (vanilla JS portal reading `public/data/jobs.json`) plus a server-rendered `/admin` page built as a string template in `src/web/app.js`. Scheduling: `node-cron` inside `src/server.js` **or** an hourly GitHub Actions workflow (`.github/workflows/telegram-automation.yml`) that runs `scripts/run-automation.js` and commits `public/data/jobs.json`.

```
src/
  config.js                      env parsing + validate()
  server.js                      Express + node-cron
  sources/scraper.js             HTML / RSS / public-Telegram listing + detail fetch, JSON-LD JobPosting, application-link candidates
  sources/publication-date.js    date parsing incl. "2 hours ago", "yesterday"
  jobs/pipeline.js               runOnce(): lock → collect today's candidates → extract → dedupe → catalog → post
  jobs/rule-based-extractor.js   title regex whitelist, section parser, labeled-field parser, deadline parser, hashtags
  jobs/application-link.js       isDirectApplicationUrl() heuristics
  jobs/job-record.js             normalised record + stable id
  jobs/post-delivery.js          resumable multi-message Telegram delivery + DM retry state machine
  presentation/telegram-post.js  deterministic HTML renderer, 4096 splitting, inline buttons
  integrations/{telegram,gemini,openrouter,supabase}.js
  storage/{seen-store,job-catalog-store,publish-log-store}.js
  web/app.js                     Basic-auth /admin (one HTML form), /run, /post, /health
sources.json                     7 sources, 3 enabled (geezjobs, ethiojobs, ethiotechjobs)
supabase/migrations/…sql         tables: seen_listings, jobs, publish_logs, automation_locks + lock RPCs
```

---

## 3. Audit results — KEEP and extend these

These are real, working, and tested. Preserve behaviour and tests; refactor only to generalise.

| Area | Verdict |
|---|---|
| **Scraping core** (`scraper.js`): HTML/RSS/Telegram adapters, per-source `linkSelector`/`linkPattern`/`contentSelector`, JSON-LD `JobPosting` parsing, 25 s timeout | KEEP. Add retry/backoff, robots.txt, conditional GET, per-host throttle. |
| **Publication-date parsing** | KEEP. Reuse for freshness window. |
| **Rule-based extractor**: section parsing, labeled fields, deadline parsing, apply-method detection (link/email/phone/in-person), hashtags | KEEP as the "jobs" extractor; generalise into a plugin (Section 7). |
| **Telegram renderer**: HTML escaping, section-aware splitting under 4096 chars, continuation headers, inline button on the How-to-Apply message | KEEP. Add per-category templates (Section 8). |
| **Resumable delivery** (`post-delivery.js`): tracks which message of a multi-part post was sent, resumes after crash | KEEP. This is the hardest part and it is already good. |
| **Telegram client**: 429 `retry_after` handling, 5xx/network retry, admin-permission check | KEEP. |
| **Supabase persistence + lease lock** (`automation_locks`, `acquire/release_automation_lock`) | KEEP. Add tables, do not replace. |
| **Optional AI** (Gemini → OpenRouter → rule-based fallback, per-run caps, throttle, untrusted-text prompt) | KEEP, but move behind a feature flag and make it enhancement-only (Section 9). |
| **Tests** (`node --test`) | KEEP and extend. |



## 4. Audit results — gaps and defects to fix

Each item has evidence from the code. Fix them in the phases in Section 12.

### 4.1 Scope gaps (missing entirely)
1. **Jobs only.** No concept of category. Scholarships, fellowships, training, hackathons, competitions, conferences, events, workshops, meetups, open-source programs, developer programs and internships-as-a-distinct-type do not exist in the model, extractor, renderer, DB or UI. `TECH_ROLE` in `rule-based-extractor.js` is a whitelist of job titles only.
2. **No source management without code changes.** Sources live in `sources.json` (a file in the repo) read by `loadSources()`. Changing them means editing and redeploying. No per-source interval, health, last-success time, failure count, category, or channel routing.
3. **No admin API and no real website.** `/admin` is one HTML string with one manual-post form and a "Run now" button. There is no view of discovered / rejected / published items, no rejection reasons, no run history, no logs, no source CRUD, no settings, no edit-before-publish, no health dashboard.
4. **No structured run history or rejection log.** `lastRun` stats live in process memory. `seen_listings.status` is a bare string (`rule-rejected`, `skip-prefilter`, `not-published-today`, …) with no reason, score, or source id. Observed in the shipped state: of 111 seen URLs, 60 `rule-rejected`, 41 `skip-prefilter`, 10 `posted` — and nobody can see why.
5. **Single channel only** (`TELEGRAM_CHANNEL_ID`). The spec requires routing by category to "the appropriate channel".
6. **Source coverage is thin.** Only 3 Ethiopian job boards are enabled; 4 are disabled because they returned empty/522/unreachable. No sources at all for scholarships, hackathons, events, open-source programs, company career pages, or RSS/API-based global tech opportunities.

### 4.2 Reliability defects
7. **Duplicate posts have already happened.** `data/publish-log.jsonl` shows "IT Project Manager" posted twice (Telegram message IDs 269 and 270, about one second apart, triggers `startup` and `github-actions`) and "Senior Network and System Administrator" three times. This is most likely from the earlier file-based store and two schedulers running at once, but it is **not proven**. Reproduce it with a concurrency test and make duplicates impossible at the database level (unique constraint + atomic claim before sending), not only by an application-level check.
8. **Canonical dedupe key is weak.** `cKey = sha(norm(title) + '|' + norm(company))`. The publish log shows `company: null` for the IT Project Manager post, so the key becomes `"it project manager|"` — which would wrongly block **every** future "IT Project Manager" post from any company, forever. Also: no URL canonicalisation (utm params, trailing slashes), no fuzzy match across sources, and no time window (a genuinely re-opened vacancy a month later is blocked permanently).
9. **"Today-only" gate loses opportunities.** The pipeline posts only if the source's publication date equals today in `Africa/Addis_Ababa`; anything else is marked `not-published-today` and never reconsidered; anything with no verifiable date is marked `missing-published-date` forever. If the runner is down for a day (GitHub scheduled runs are best-effort and public-repo schedules are disabled after 60 days of repo inactivity), that day's jobs are lost. Replace with a configurable **freshness window** (default 72 h, per source) plus dedupe, and a fallback of "first seen at" when the source gives no date.
10. **Two competing schedulers and a non-live site.** node-cron (needs an always-on process) vs hourly GitHub Actions (best-effort timing, commits `jobs.json` into the repo, static site only updates after a Pages rebuild). The website cannot be a live management UI on static Pages. The platform needs **one always-on backend** that owns scheduling and exposes an API.
11. **Scraping is fragile.** `axios.get` has no retry/backoff, no robots.txt, no conditional GET, only a flat 300 ms sleep, no per-source circuit breaker, no detection of "0 listings = selector broke" beyond a string in `stats.errors`, and no source health history. Disabled sources were disabled by hand after failures.
12. **Application-link handling contradicts the requirement.** `telegram-post.js` always adds a **"Job Details" button pointing at the source page**, and falls back to the text "See the Job Details page for application instructions" when no direct link is found. The spec says to avoid sending users back to the source when a more direct destination exists. Also: the scraper never *follows* the source's "Apply" button/redirect to resolve the real external destination (e.g. a `/apply` redirect to a company ATS); emails are harvested from the entire page text with no filtering, so the aggregator's own support/contact emails can be published as the application address; no deobfuscation (`name [at] company [dot] com`); no `mailto:` subject/body parsing.
13. **Template does not match the BikatTech format.** The spec's job format is: Job Title, Company, Location, Job Type, Qualification, Experience, Vacancies, Deadline, Job Overview, Key Responsibilities, Requirements, How to Apply. The renderer outputs "Employment Type" instead of "Job Type", "About the Job" instead of "Job Overview", puts Experience in its own list after Requirements, and adds extra fields (Work Arrangement, Salary, Published). Align it exactly (extra fields may be appended only when present).
14. **Job classification is too narrow and too opaque.** `TECH_ROLE` only matches an enumerated list of title patterns (e.g. misses "Laravel Developer", "Flutter Developer", "Odoo Developer", "Network Technician", "IT Officer", "Systems Support", "Technical Officer – Software", "Scrum Master"); `NON_TECH_ROLE` rejects by keyword with no scoring; there is no confidence score and no per-rejection reason.
15. **Test-channel config is baked into the workflow.** `CHANNEL_HANDLE: "@edevelopers"` is hard-coded in the workflow, and `config.js` falls back to `@BikatTech` — an easy way to post to the wrong channel. Channel selection must be data (DB), not env/YAML.

### 4.3 Security and operations
16. Admin uses HTTP Basic auth with a single shared password, in-memory brute-force counter (reset on restart), no sessions, no roles, bound to `127.0.0.1` with an instruction "do not expose to the internet". A real website needs proper authentication.
17. Secrets handling is acceptable (`.env` excluded, empty in the zip) — keep it that way. Public repo + committed catalog snapshot is no longer needed once the backend serves an API.
18. Supabase free projects can be paused after a period of inactivity; with an hourly scheduler that is unlikely but the health page must surface DB connectivity.
19. No structured logging, no metrics, no alerting. A silent failure at 3 a.m. is invisible. Add an optional Telegram **owner alert** (to the existing private DM chat) on: source down ≥ N runs, run crashed, posting failures, zero posts for 24 h.

---

## 5. Target architecture

Monorepo, still Node/JS (TypeScript optional but **do not** convert existing files wholesale; new code may be TS if you add a build step, otherwise stay JS to match the repo).

```
bikattech-bot/
  server/                    (evolve src/ → keep the same modules, add below)
    src/
      api/                   REST API for the website (Express routers, zod validation)
      auth/                  session auth
      core/
        scheduler.js         DB-driven scheduler (replaces node-cron-from-env)
        runner.js            run orchestration (evolves pipeline.js)
        queue.js             DB-backed job queue (publish_queue) w/ retries
      sources/               adapters: html, rss, telegram, api(json), sitemap
      extractors/            one plugin per category (job, scholarship, hackathon, event, program)
      classify/              keyword scorer + category detector + tech relevance
      presentation/          per-category templates + renderer
      publish/               channel routing, delivery (keep post-delivery.js)
      integrations/          telegram, supabase, (optional) ai/*
      storage/               repositories (keep existing stores, add new)
    supabase/migrations/     new migrations only (never edit the applied one)
  web/                       React admin app (Vite + React + TypeScript)
  Dockerfile, docker-compose.yml
```

**Runtime (owner has no budget — see Section 15 for the mandatory deployment profile):** the backend is ONE Node process (Express API + DB-driven scheduler + publish worker) deployed as a **Render Free Web Service**, kept reachable by **UptimeRobot** and backed up by an external "tick" trigger. The React website is deployed **separately** on a free static/edge host (Vercel Hobby or Cloudflare Pages) and talks to the API through a same-origin proxy. The code must stay portable (Docker, env-only config, no local state) so it can move to Oracle Cloud Always Free or similar without changes. **Retire the GitHub Actions *publishing* job and stop committing `jobs.json`**, but keep a tiny GitHub Actions workflow whose only job is to call `POST /api/tick` as a backup trigger. The public job portal is a public React route backed by `GET /api/public/opportunities`.

**Database:** keep Supabase Postgres and the existing tables and lock functions. Put every DB call behind repository modules so the storage can later move to plain Postgres/SQLite without touching business logic. All new schema goes in **new timestamped migration files** run by the existing `scripts/migrate.js`.

---

## 6. Data model (new migrations)

Keep `seen_listings`, `jobs`, `publish_logs`, `automation_locks`. Add:

```sql
-- sources, managed from the website
sources(
  id uuid pk, name text unique, type text check in ('html','rss','telegram','api','sitemap'),
  url text, enabled bool default true,
  categories text[],                 -- which categories this source may yield
  channel_id uuid null,              -- optional override of category routing
  interval_minutes int default 60, max_items_per_run int default 50,
  freshness_hours int default 72,
  config jsonb,                      -- linkSelector, linkPattern, contentSelector, fieldSelectors, headers, jsonPaths…
  respect_robots bool default true,
  last_run_at timestamptz, last_success_at timestamptz,
  consecutive_failures int default 0, last_error text,
  status text default 'unknown'      -- healthy | degraded | down | disabled | unknown
)

-- every candidate the system ever looked at, with a reason when rejected
opportunities(
  id uuid pk, category text,         -- job|internship|scholarship|fellowship|training|hackathon|competition|conference|event|workshop|meetup|opensource|program
  source_id uuid, source_url text, canonical_url text,
  dedupe_key text, content_hash text,
  status text,                       -- discovered|extracted|rejected|duplicate|expired|queued|publishing|published|failed|manual_draft
  reject_reason text, reject_code text,   -- e.g. NOT_TECH, MISSING_TITLE, NO_APPLY_PATH, EXPIRED, DUPLICATE_OF
  relevance_score numeric, extraction_method text,  -- 'rules'|'ai'|'manual'
  data jsonb,                        -- normalised fields (category-specific)
  apply jsonb,                       -- {method,url,emails,phones,instructions,resolved_from}
  rendered jsonb,                    -- last rendered messages
  published_at_source timestamptz, deadline date,
  first_seen_at, last_seen_at, updated_at
)
create unique index on opportunities(dedupe_key) where status in ('queued','publishing','published');

channels(id, name, telegram_chat_id, handle, categories text[], enabled bool,
         max_posts_per_hour int default 6, quiet_hours jsonb null, follow_footer text)

publish_queue(id, opportunity_id, channel_id, status, attempts int, next_attempt_at, last_error,
              scheduled_for, telegram_message_ids bigint[], unique(opportunity_id, channel_id))

runs(id, source_id null, trigger, started_at, finished_at, status,
     listed int, fetched int, new int, rejected int, duplicates int, published int, errors int, details jsonb)

run_events(id, run_id, at, level, source_id null, opportunity_id null, code text, message text, data jsonb)

settings(key text pk, value jsonb)   -- automation_enabled, posting_enabled, dry_run, ai_enabled, owner_alert_chat_id, timezone…
admin_users(id, email unique, password_hash, role)   -- or use Supabase Auth; pick one and document it
```

Migrate existing `jobs` / `seen_listings` rows into `opportunities` with a one-off script (idempotent). Keep the old tables read-only for one release.

---

## 7. Pipeline (core automation, no AI required)

Orchestrated by `core/runner.js`, evolving `jobs/pipeline.js`. One run per due source (scheduler picks sources where `now - last_run_at ≥ interval_minutes`, with jitter). Take the existing DB lease per source (generalise `acquire_automation_lock` to take a lock name) so two processes never run the same source.

1. **Discover.** Adapter lists items (`html` / `rss` / `telegram` / `api` / `sitemap`). Conditional GET; skip unchanged listing pages. Add a **generic `api` adapter** (JSON path mapping in `config`) for public APIs and a **`sitemap`** adapter. Record `runs` + `run_events`.
2. **Pre-dedupe.** Skip URLs already seen by canonical URL (strip `utm_*`, `ref`, fragments, trailing slash, `www.`).
3. **Fetch detail** with retry (3 tries, exponential backoff + jitter, honour `Retry-After`), per-host concurrency 1 and minimum delay (default 1.5 s), robots.txt cache.
4. **Extract (plugin by category).** Each plugin exports `detect(item) → score`, `extract(detail) → fields + confidence`, `validate(fields) → {ok, errors[]}`. Order of data sources: JSON-LD (`JobPosting`, `Event`, `Course`, `EducationalOccupationalProgram`), then site-specific CSS rules from `sources.config`, then generic section/label parsing (existing code), then regex fallbacks. Keep the existing job logic as `extractors/job.js`.
5. **Classify** (`classify/`): weighted keyword scoring with an editable keyword list in `settings` (tech terms ± weights, negative terms, title vs body weighting, category cues like "scholarship", "hackathon", "call for speakers", "bootcamp", "Google Summer of Code"). Output `{category, relevance_score, reasons[]}`. Reject below threshold with `reject_code=NOT_TECH` and store the matched/negative terms as the reason. Replace the hard `TECH_ROLE` whitelist with this scorer; keep the whitelist as a strong positive signal. Threshold configurable per source.
6. **Validate completeness** per category (Section 8 lists required fields). Missing required fields → `rejected` with `MISSING_<FIELD>`; never publish half-empty posts.
7. **Expiry / freshness.** Reject if the deadline or event end date has passed. Accept if source date within `freshness_hours`, or if undated and first seen now. Replace the Addis "today-only" gate.
8. **Resolve application destination** (Section 8.2).
9. **Dedupe** (Section 8.3), then insert into `opportunities`, then enqueue into `publish_queue` per routed channel.
10. **Publish worker** (separate loop, every minute): claim due queue rows with `FOR UPDATE SKIP LOCKED` (via an RPC), enforce channel rate limits (global ≤ 20 msgs/min, per-chat ≤ 1 msg/s, and `max_posts_per_hour`), send through the existing resumable `deliverPost`, write `publish_logs`, update status, schedule retries with backoff (1 m, 5 m, 30 m, 2 h; then `failed` and alert). Spread posts over time instead of bursting.
11. **Monitor.** Update source health; mark `degraded` after 2 consecutive failures or when a normally-productive source returns 0 items, `down` after 5; send an owner alert once per state change.

**Ambiguous Telegram timeouts:** if a send times out after the request may have reached Telegram, mark the queue row `needs_review` and surface it in the UI instead of auto-retrying (the repo README already flags this risk).

---

## 8. Categories, templates, application links, dedupe

### 8.1 Category templates
Keep the **job template exactly** in this order (omit a line only when the value is genuinely absent, never print "N/A"):

```
<b>{Job Title} – {Company}</b>
<b>Company:</b> …
<b>Location:</b> …
<b>Job Type:</b> …
<b>Qualification:</b> …
<b>Experience:</b> …
<b>Vacancies:</b> …
<b>Deadline:</b> …

<b>Job Overview</b>
…
<b>Key Responsibilities</b>
- …
<b>Requirements</b>
- …
<b>How to Apply</b>
… (+ inline "Apply Here" button when a link exists)

Follow {handle} …
#BikatTech #…
```

Add templates (same renderer, same splitting logic) for:
- **Internship / Training / Bootcamp:** Title, Organisation, Location/Online, Duration, Eligibility, Stipend/Cost, Deadline, Overview, What You'll Learn, Requirements, How to Apply.
- **Scholarship / Fellowship:** Title, Provider, Country/Level, Funding & Benefits, Eligibility, Deadline, Overview, Required Documents, How to Apply.
- **Hackathon / Competition / Challenge:** Title, Organiser, Format (online/onsite), Location, Dates, Registration Deadline, Prizes, Team size, Eligibility, Overview, How to Register.
- **Conference / Event / Workshop / Meetup:** Title, Organiser, Date & Time (with timezone), Venue/Online, Cost, Overview, Speakers/Agenda (if present), How to Register.
- **Open-source / Developer program:** Title, Organisation, Dates, Stipend/Benefits, Eligibility, Overview, How to Apply.

Required fields per category are defined next to each template in code and enforced by `validate()`. Templates are pure functions `(opportunity, channel) → messages[]` with snapshot tests.

### 8.2 Application destination (very important)
Priority order for the "How to Apply" target:
1. Structured data URL (`directApplyUrl` / `applicationUrl`) → 2. an "Apply" / "Register" / "Submit application" anchor on the page whose URL is **followed (HEAD/GET, ≤ 5 redirects)** and resolved to its final external destination; if the final host is a job board's internal apply route (login-wall), keep scanning → 3. external form hosts (Google Forms, Microsoft Forms, Typeform, Jotform, Airtable, Tally, company ATS: Greenhouse, Lever, Workable, SmartRecruiters, Ashby…) → 4. an **application email** found in the apply section or near apply keywords (rank by proximity; ignore the source site's own domain emails, `noreply@`, `support@` of the aggregator; deobfuscate `[at]`/`(dot)`; keep the `mailto:` subject if present) → 5. phone / in-person address → 6. **only if nothing else exists:** the source URL, labelled honestly as "Apply on {source}".
Store `apply.resolved_from` for debugging. **Remove the unconditional "Job Details" button;** show it only in case 6 or as a secondary button when the admin setting `show_source_button` is on. For email applications, render the address in `<code>` so it is tap-to-copy, plus the suggested subject line. Keep `isDirectApplicationUrl` and its tests; add tests for redirect resolution and email ranking.

### 8.3 Dedupe
`dedupe_key` per category from normalised fields, **never from a null field**: if company/organiser is missing, fall back to the canonical domain of the apply URL or source host; if still missing, use `canonical_url`. Jobs: `title+company+location`; events: `title+start_date+venue/online`; scholarships: `title+provider+deadline year`. Layered checks: (1) canonical URL exact, (2) `dedupe_key` exact, (3) **content similarity** (token-set Jaccard ≥ 0.85 on title and ≥ 0.8 on description shingles within the same category and ±30 days), (4) same apply URL/email + similar title. Dedupe window: 60 days for jobs, until the event/deadline for the others. Enforce with the partial unique index in Section 6 and **claim before send**: insert `publishing` row first, send second, mark `published` third.

---

## 9. Optional AI layer

- Behind `settings.ai_enabled` (default **false**) and per-provider keys. Interface `ai.enhance(opportunity, rawText) → partial fields | null`.
- Used only to (a) fill missing fields, (b) re-score borderline relevance (score between thresholds), (c) tidy the overview text. It **never** decides publish/skip on its own and **never** overrides fields the rules extracted with high confidence, and **never** supplies application URLs/emails (only values literally present in the source are accepted).
- Hard caps: calls per run and per day, a circuit breaker (after 3 failures stop calling AI for 30 min), 5 s spacing for free tiers, and a clear `extraction_method` marker. Treat page text as untrusted (keep the existing injection-resistant prompt).
- Free-tier model names and quotas change; make the model an editable setting and verify it at build time instead of hard-coding (the repo currently defaults to `gemini-3.8-flash` and `openrouter/free`).
- An automated test must run the entire pipeline with AI disabled **and** with an AI adapter that throws, and assert identical publish behaviour.

---

## 10. Backend API (Express, zod-validated, session-authenticated)

Auth: email + password (argon2/bcrypt) with HttpOnly SameSite=Lax session cookie, CSRF token for mutating requests, login rate limiting stored in DB, roles `admin` / `viewer`. Seed the first admin from `ADMIN_EMAIL` / `ADMIN_PASSWORD` env on first boot. Secrets (bot token, AI keys) are **write-only** through the API (never returned).

```
POST   /api/auth/login | /logout        GET /api/auth/me
GET    /api/dashboard                   counts, last 24h/7d, queue depth, health summary
GET/POST/PATCH/DELETE /api/sources      + POST /api/sources/:id/test   (dry-run: list N items, show extracted preview, no writes)
POST   /api/sources/:id/run             run now        POST /api/sources/:id/toggle
GET    /api/opportunities               filters: status, category, source, q, date range, reject_code; pagination
GET    /api/opportunities/:id           full data, rendered preview, event timeline
PATCH  /api/opportunities/:id           edit fields → re-render preview
POST   /api/opportunities               manual create (any category)
POST   /api/opportunities/:id/publish   publish now (choose channel(s)) | /requeue | /reject | /restore
GET    /api/opportunities/:id/preview   rendered Telegram messages (HTML) per channel
GET/POST/PATCH/DELETE /api/channels     + POST /api/channels/:id/verify   (bot is admin? can post?)
GET/PATCH /api/settings                 automation on/off, posting on/off, dry-run, thresholds, keyword lists, AI flag, alerts
GET    /api/runs, /api/runs/:id         history + events
GET    /api/logs                        filterable run_events/publish_logs
GET    /api/health                      db, telegram, scheduler heartbeat, per-source status, queue lag
POST   /api/automation/run-all | pause | resume
GET    /api/public/opportunities        unauthenticated, cached, published only (for the public portal)
GET    /health                          plain uptime check for the host
```

Scheduler heartbeat: write `settings.scheduler_heartbeat` every minute; `/api/health` reports `stale` if older than 3 minutes.

---

## 11. Website (React)

Vite + React + TypeScript, React Router, TanStack Query, a small component library (shadcn/ui or Mantine), Tailwind. Mobile-friendly. Built to `web/dist` and deployed to Vercel (or Cloudflare Pages) as a static site; Express may also serve it as an optional fallback. The app must show a friendly "server is waking up, retrying…" state, because the Render backend can take about a minute to wake from sleep. Pages:

1. **Login.**
2. **Dashboard** — automation status (running / paused / error), next run per source, published today/week, queue depth, rejection rate, source health cards, last errors, "Run all now", global pause switch.
3. **Sources** — table with status badge, last success, failures, items/run; add/edit drawer (type, URL, categories, interval, freshness, selectors, headers); **"Test source"** button showing listed items and extracted previews before enabling; enable/disable toggle; duplicate source; import/export JSON.
4. **Opportunities** — tabs: Discovered · Queued · Published · Rejected · Duplicates · Failed · Drafts. Filters by category/source/date/search. Rejected tab shows `reject_code` + human-readable reason and matched keywords, with **Restore → publish** action.
5. **Opportunity detail / editor** — structured form generated per category, live Telegram preview (split into the exact messages that will be sent, with the button), validation errors inline, **Publish now**, **Save draft**, **Schedule**, channel picker, timeline of events.
6. **Create manually** — same editor, blank, any category.
7. **Channels & Telegram** — add channel, verify bot permissions, category routing, rate limits, quiet hours, footer text, test message, owner-alert chat.
8. **Runs & Logs** — run history with per-source breakdown, expandable events, log viewer with level/source filters, CSV export.
9. **Settings** — automation switches, dry-run, thresholds, keyword lists editor (tech / negative / category cues), freshness defaults, AI toggle and caps, timezone.
10. **Public portal** (`/`, no login) — port the existing search/filter UI (it already has search, location/type filters, pagination, safe-URL checks) to React, extended with a category filter; keep the link to BikatTech CV Studio.

Accessibility and quality: keyboard navigation, loading/empty/error states, optimistic updates only where safe, confirm dialogs for destructive actions, no secrets in client bundles.

---

## 12. Implementation phases (stop and report after each)

**Phase 0 — Baseline & audit confirmation.** `npm ci`, run tests, read the code, list any disagreement with Section 4, add a concurrency test that reproduces or disproves the duplicate-post issue (4.2-7).

**Phase 1 — Reliability foundation (no new features).**
New migrations (Section 6), repositories, `runs`/`run_events` logging in the existing pipeline, fix dedupe keys (8.3) with the partial unique index and claim-before-send, replace today-only gate with freshness window, fetch retry/backoff/robots/throttle, align the job template to Section 8.1, fix the application-link behaviour (8.2). Migrate old data. All old tests still green; add new ones.

**Phase 2 — Sources in the database + scheduler.**
`sources` table + CRUD repo, DB-driven scheduler with per-source intervals and per-source lock, source health state machine, owner alerts, `api`/`sitemap` adapters, "test source" dry run. Import `sources.json` into the table on first boot. Retire node-cron-from-env and the GitHub scheduler.

**Phase 3 — Categories and classification.**
Classifier + editable keyword settings, extractor plugins and templates for all categories, per-category validation and routing to channels, publish queue worker with rate limits and retries.

**Phase 4 — API and auth.** Everything in Section 10 with tests (supertest) including auth, CSRF, validation errors, and secret write-only behaviour.

**Phase 5 — React website.** Section 11, built against the real API. Playwright smoke tests for login → add source → test source → view rejected → edit → publish (against a fake Telegram client).

**Phase 6 — Sources and hardening.** Add working sources (below), fix/replace the 4 disabled ones or leave them disabled with documented reasons, Dockerfile + `render.yaml` blueprint + `vercel.json`, the full Section 15 deployment profile (including the Render-sleep and restart tests), deployment guide, backup/restore notes, load test with 500 fake items.

**Phase 8 — Portability (only when asked).** Write `deploy/oracle.md` and `deploy/fly-or-koyeb.md`: the exact steps to move the same container to Oracle Cloud Always Free (or another host) and drop the keep-alive workaround, with no code changes beyond env vars.

**Phase 7 — Optional AI.** Section 9 behind the flag, with the "AI off / AI throws" parity tests.

Suggested starting sources (verify each site's terms and robots.txt before enabling; many change layout, so each needs a "test source" pass): existing GeezJobs, EthioJobs, EthioTechJobs; Ethiopian and regional job boards; company career pages with JSON-LD; RSS/feeds from developer-event and hackathon aggregators; scholarship portals' RSS; open-source program pages (e.g. Google Summer of Code, Outreachy, MLH); public Telegram channels via `t.me/s/…`; Devpost / MLH-style listings where permitted. Mark each with its categories and a note about attribution.

---

## 13. Quality bar and acceptance tests

The work is done only when **all** of these are demonstrably true:

1. With **no AI keys** and Telegram pointed at a fake client, a full run discovers fixtures from each adapter type, rejects non-tech items with stored reasons, publishes valid ones in each category, and publishes **nothing twice** across 50 repeated runs and two concurrent runners.
2. A job with null company is not blocked by an unrelated job of the same title (regression test for 4.2-8).
3. Killing the process mid-post and restarting resumes without re-sending already-sent parts (existing behaviour preserved).
4. Taking a source offline raises `degraded` → `down`, sends one owner alert, and recovers automatically when it returns.
5. 429 and 5xx from Telegram and from sources are retried with backoff; the queue never loses an item.
6. Every application link published is either a resolved external destination, an extracted email, a phone/address, or an explicitly labelled source fallback; the aggregator's own emails are never published.
7. Job posts match Section 8.1 field order exactly (snapshot test).
8. Website: add a source, test it, enable it, see its items appear, reject one, restore it, edit and manually publish another — end-to-end in Playwright.
9. `docker compose up` on a clean machine with only `.env` filled starts everything; `/health` is green; first admin can log in. The Section 15 sleep/restart/catch-up tests pass.
10. No secret appears in logs, API responses, client bundle, or git history. `.env.example` lists every variable.
11. README/Docs updated: architecture, env vars, adding a source, adding a category plugin, deployment, backup, troubleshooting.

**Engineering rules:** small commits per phase; migrations are append-only; every new module has tests; no `console.log` in library code (use a structured logger with levels); config validated at boot with clear errors; no unbounded loops or in-memory growth; timezone-safe date handling (store UTC, display `Africa/Addis_Ababa` by default, configurable).

---

## 15. Deployment profile — zero-budget (MANDATORY; overrides anything above that conflicts)

**Chosen stack (all free):** Backend → **Render Free Web Service** · Database → **Supabase Free** (already used) · Uptime pings → **UptimeRobot Free** · Website → **Vercel Hobby** (or Cloudflare Pages) · Backup trigger → **GitHub Actions cron** · Later fallback → **Oracle Cloud Always Free**.

### 15.1 Facts about this stack (verified from vendor docs on 2026-12-02 — re-check before relying on them)
- Render Free web services **spin down after 15 minutes without inbound traffic**; waking takes about a minute. The workspace gets **750 free instance hours per month**, and a 31-day month is 744 hours, so **one** always-awake free service fits and a second one does not. Do not create any other free Render web service in the same workspace.
- The Render filesystem is **ephemeral** (lost on restart, redeploy or spin-down) and Render **may restart the service at any time**. No persistent disk, no SSH/shell, no one-off jobs. Outbound SMTP ports (25/465/587) are blocked, so **no email alerts** — use Telegram owner alerts.
- Render may suspend free services with unusually high outbound traffic. Keep scraping polite and small (Section 15.4).
- **Policy risk:** a Render staff reply on their community forum says artificially keeping a free service awake "goes against the spirit of the free tier". Render's free-tier docs do not forbid it, but it can change. Therefore the system must stay **portable** (15.6) and must tolerate being asleep (15.2).
- UptimeRobot Free: checks every **5 minutes**, up to **50 monitors**, and its help page states no commercial-use restriction.
- Vercel Hobby is free with large included usage; check Vercel's current terms for commercial use before monetising. Cloudflare Pages is an equivalent alternative.

### 15.2 Sleep-tolerant, restart-safe design (required)
1. **No timing logic in process memory.** Every source has `next_run_at` in the database. A single `tick()` function finds sources/queue rows that are due, takes DB locks, does the work and returns. `tick()` runs (a) once on boot, (b) every 60 s via `setInterval` while awake, and (c) whenever `POST /api/tick` is called. Missing a whole hour of ticks must cause an orderly **catch-up** (bounded burst: max N sources and M posts per tick, spread over time), never a flood and never lost items.
2. **No local state.** Delete use of `data/*.json`, `automation-state/`, local JSONL logs and any file cache. Logs go to stdout and to `run_events` (with a retention job deleting events older than 14 days to stay inside Supabase's free storage).
3. **Restart-safe publishing.** Rows stuck in `publishing` longer than 10 minutes are returned to the queue or marked `needs_review` by `tick()` (lease expiry). Keep the existing resumable multi-message delivery.
4. **Graceful shutdown:** on `SIGTERM` stop taking new work, finish or checkpoint the current send, release locks, exit within 10 s.
5. **Cold-start speed:** lazy-load heavy modules, no migrations on boot (run `npm run migrate` from the deploy step or manually), health route available within a few seconds.

### 15.3 Endpoints and triggers
- `GET /health` — extremely cheap, no DB call, returns `{ok:true,uptime}`. This is what **UptimeRobot** pings every 5 minutes (HTTP(s) monitor, alert contact = owner's email). Deep checks live in the authenticated `/api/health`.
- `POST /api/tick` — requires header `Authorization: Bearer $TICK_TOKEN` (constant-time compare), returns `202` immediately and runs `tick()` in the background, idempotent and safe if called concurrently (DB locks).
- **Backup trigger:** `.github/workflows/tick.yml` — cron every 15–30 minutes plus `workflow_dispatch`, one `curl --retry 3 --max-time 90` to `/api/tick` using repository secrets `RENDER_URL` and `TICK_TOKEN`. It contains **no** scraping or publishing logic and **no** Telegram/Supabase secrets. (Optional extra: a free cron-job.org job doing the same.)
- UptimeRobot also sends the owner an email when Render is down; additionally the app sends a Telegram DM alert when it boots after an unexpectedly long gap (`now - last_heartbeat > 20 min`) so the owner knows catch-up happened.

### 15.4 Resource budget for the free instance
- Assume a **small instance (treat ~512 MB RAM and a fraction of one CPU as the budget — Render's docs page I read did not list exact specs, so measure it)**. Run Node with `--max-old-space-size=384`, no headless browser in production, cap fetched HTML at 2 MB, concurrency 1–2 overall, stream/parse and release, no giant in-memory arrays.
- Keep total outbound traffic modest: conditional GET, `max_items_per_run` defaults 20–30, listing pages fetched at most once per `interval_minutes` (default 30–60), detail pages fetched only for unseen URLs.
- Add a self-check: log RSS/heap each tick into `runs.details`; alert the owner if RSS > 80% of the configured budget.

### 15.5 Website on Vercel (or Cloudflare Pages) ↔ API on Render
- Use `vercel.json` **rewrites** so the browser calls `/api/*` on the Vercel domain and Vercel proxies to the Render URL. This keeps the session cookie first-party (cross-site cookies between `*.vercel.app` and `*.onrender.com` are blocked by many browsers). Document the Cloudflare Pages equivalent (`_redirects` proxy or a Pages Function) as an alternative.
- Cookies: `HttpOnly; Secure; SameSite=Lax`. CSRF token for mutating calls. `CORS_ORIGIN` env var only for local development.
- Public portal pages call `/api/public/opportunities` with short caching (`Cache-Control: public, max-age=60, stale-while-revalidate=300`) so visitors rarely wake the backend unnecessarily.
- Build with `VITE_API_BASE=/api`. No secrets in the bundle.

### 15.6 Portability (so the Oracle fallback is a redeploy, not a rewrite)
- Everything configured by environment variables; one `Dockerfile` (node:22-alpine, non-root, `HEALTHCHECK`), a `render.yaml` blueprint (web service, free plan, health check path `/health`, env var declarations with `sync: false` for secrets), and a `docker-compose.yml` for local/Oracle.
- No Render-specific APIs in code. Read the port from `PORT`.
- Required env vars documented in `.env.example`: `DATABASE/SUPABASE_*`, `TELEGRAM_BOT_TOKEN`, `SESSION_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `TICK_TOKEN`, `PUBLIC_WEB_ORIGIN`, optional AI keys.
- Deliver a short **runbook**: create Supabase project → run migrations → deploy on Render → create UptimeRobot monitor → add GitHub secrets → deploy Vercel → create first admin → verify with a private test channel.

### 15.7 Extra acceptance tests for this profile
1. Simulate a 3-hour outage (set `next_run_at` and clocks back): the first tick performs a bounded catch-up, publishes each opportunity once, and does not exceed per-channel rate limits.
2. Kill the process with `SIGKILL` mid-publish: after restart no message is duplicated and no queue row is stuck.
3. Call `/api/tick` 10 times concurrently: exactly one execution does the work for each due source.
4. `/health` responds in < 100 ms without touching the database.
5. A `web` build deployed behind the Vercel rewrite can log in, hold the session cookie, and call a mutating endpoint with CSRF.
6. Memory stays below the configured budget during a 500-item fixture run.

---

## 16. How to respond

For each phase: (1) a short plan listing files you will add/change, (2) the implementation, (3) the commands to run the tests, (4) a summary of what changed, what you verified, and what you could **not** verify (for example live scraping of third-party sites or real Telegram delivery). Do not claim a source works unless you fetched it. Ask me before any destructive data migration, and before posting to the production channel — use a private test channel until I say otherwise.

Start now with **Phase 0**.