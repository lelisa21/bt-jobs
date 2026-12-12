# BikatTech Jobs

BikatTech collects Ethiopian technology opportunities, stores them in Supabase, and can publish approved items to Telegram. The React/Vite site uses the Express API; the API and scheduler run together as one small service. Durable schedules, queues, sessions, source health, and run history live in Supabase. The process keeps no durable local state.

## Requirements

- Node.js 20.18.1 or later for local development; production images use Node 22.
- A Supabase project and its HTTPS project URL, server-only secret key, and PostgreSQL connection URI.
- Telegram and Gemini credentials are optional until publishing or AI extraction is enabled.

## Local setup

1. Run `npm ci` and copy `.env.example` to `.env`.
2. Configure `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_DB_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, a random `SESSION_SECRET`, and a random `TICK_TOKEN`.
3. Apply database changes explicitly before deploying or starting a new version:

   ```powershell
   npm run migrate
   npm run migrate-opportunities
   ```

4. Build the public site and start the API:

   ```powershell
   npm run build:site
   npm start
   ```

The first non-dry-run boot creates the configured admin if it does not exist and seeds missing source definitions from `sources.json`. Existing source rows are not overwritten, so edits made in the admin portal remain authoritative. `SESSION_SECRET` must be stable and set before first login; changing it logs out current sessions.

To deliberately apply the reviewed source definitions in `sources.json` to existing rows once, run `npm run sync:sources`. It schedules newly enabled or reconfigured sources immediately, resets their stale health state, and preserves unchanged sources' schedules and health; ordinary restarts never overwrite admin edits.

The EthioTechJobs purge is a separate, destructive database operation. Run `npm run purge:ethiotechjobs` with `SUPABASE_DB_URL` set in the process environment to preview affected counts. Apply only after reviewing the preview with `npm run purge:ethiotechjobs -- --apply --confirm=ethiotechjobs`. It disables that source, removes linked database records/history, preserves catalog jobs that still cite another source, and refuses while a source run or delivery is unresolved. Telegram messages already sent are not deleted from the channel.

## Sources and publishing

Enabled sources, intervals, health, and extraction settings are in Supabase. `sources.json` seeds only missing rows. Keep `respect_robots` enabled, use attribution, and validate selectors with the authenticated source preview before enabling a source. Current source decisions and disabled source reasons are recorded in `sources.json`. Applying `npm run sync:sources` updates only the named definitions in that file, schedules newly enabled or reconfigured sources immediately, and preserves separately added admin sources.

Collection requires an explicit publication date in the configured local day (`JOB_TIME_ZONE`, default `Africa/Addis_Ababa`); it never treats first-seen time as a publication date. Listings with known old dates are discarded before detail fetching, and listings without a date are fetched once to check the detail page, then marked handled if still undated. `publication_window: "rolling_24h"` is available for sources that publish precise timestamps. The technology classifier and source category allow-list still run before extraction and publishing.

The reviewed primary set enables EthioJobs, the public Opportunity Alerts feed, and Afriwork. EthioJobs uses the requested IT, Technology, and Security category URL; its listings still pass the current-day and technology classifier checks because category pages can include unrelated roles. Afriwork uses its public anonymous GraphQL listing request with the selected software engineering, data science, and information technology sectors, plus a server-side filter for the current Addis Ababa day. Each result is then fetched from its public Afriwork job-detail page. GeezJobs' requested filtered route is disallowed by robots.txt; Hahu's page exposed no parseable job links; and Palm Jobs returned HTTP 429 to a robots-compliant request, so those sources remain disabled. LinkedIn's requested route is also disallowed by robots.txt. EthioTechJobs has been removed from the source definitions; the legacy `pamjobs` record remains disabled. Source type `afriwork` requires the matching database migration before source sync. Run `npm run migrate` and then `npm run sync:sources` to apply the reviewed source list to matching database rows; admin-added sources are not removed.

The public portal keeps opportunity cards compact and displays a source publication date only when one is verified; otherwise it labels the date as when BikatTech collected the listing. Job detail views follow the BikatTech field order, responsibilities, requirements, application instructions, follow link, and hashtags. Other opportunity categories retain their category-specific detail view.

The scheduler prunes job data on each tick. The `opportunities`, `jobs`, `seen_listings`, `publish_logs`, `runs`, and `run_events` tables retain only the last seven days and at most the 100 newest eligible rows per table. Pruning an opportunity also removes its queued delivery. Active publishing opportunities, unresolved channel posts, and pending direct messages are preserved until resolved; expired delivery claims are removed. Source configuration, settings, channels, and administrator records are not job-history data and are not pruned.

The scheduler checks for due sources at startup and every minute. `/health` reports process liveness; `/ready` reports scheduler readiness and remains unavailable until database-backed initialization succeeds. If startup initialization fails transiently, the service retries with bounded exponential backoff; authenticated `POST /api/tick` requests return `503` until it is ready. The GitHub Actions workflow calls only this endpoint. Catch-up work is bounded by `MAX_SOURCES_PER_TICK` (default 3), each source's item cap, and one queued delivery per tick. `MAX_POSTS_PER_RUN` limits new opportunities enqueued per collection run (default 5), and its admin setting is restored from Supabase on restart. Each queued opportunity is routed to every matching channel, so delivery-row counts may exceed the post cap. Run history stores queued posts and channel deliveries separately; successful sends are recorded in publish history. Queue claims that remain in `publishing` for 10 minutes are moved to `needs_review` because a Telegram outcome may be ambiguous.

Telegram sending is off by default. To enable it, set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHANNEL_ID`, and `POSTING_ENABLED=true`, verify bot permissions, then test in a private channel first. Keep posting off while validating source extraction. Optional AI enhancement is off by default (`GEMINI_ENABLED=false`). Deterministic extraction decides relevance, eligibility, and application details; enabled AI providers can structure job overviews, responsibilities, and requirements through sequential fallbacks. The Settings page lets an admin change Gemini and OpenRouter model identifiers. Builds run `npm run verify:ai-config` to check configured flags and model identifiers. Run `npm run verify:ai-config -- --remote` with provider keys before enabling a model to verify account access. AI calls share a 10-call run cap and a 50-call daily database cap; each summary/structure model request times out after seven seconds before falling through to the next provider or local parsing.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Server API connection; never expose the secret key in Vite variables. |
| `SUPABASE_DB_URL` | TLS PostgreSQL URI used only by explicit migration commands. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `SESSION_SECRET` | Initial admin and signed session-token hashing. |
| `PUBLIC_WEB_ORIGIN` | Public frontend origin for deployment records and operational links. |
| `TICK_TOKEN` | Bearer token for `POST /api/tick` and the GitHub backup workflow. |
| `MEMORY_BUDGET_MB` | Alert budget, default 512 MiB; alert threshold is 80%. |
| `PORT`, `HOST` | HTTP listener; Render sets the port in production. |
| `POSTING_ENABLED`, Telegram variables | Optional Telegram publisher. Keep off until verified. |
| `GEMINI_ENABLED`, `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional AI enhancement; disabled by default. |
| `GROQ_ENABLED`, `GROQ_API_KEY`, `GROQ_MODEL` | Optional summary fallback; disabled by default. Configure a currently supported model explicitly. |
| `MAX_SOURCES_PER_TICK` | Bounded source catch-up, default 3. |
| `MAX_POSTS_PER_RUN` | Maximum new opportunities enqueued per collection run, default 5; each may fan out to multiple channels. A saved admin setting overrides it. |
| `OPENROUTER_ENABLED`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | Optional AI provider and free-model summary fallback, disabled by default. |
| `MAX_AI_CALLS_PER_RUN`, `MAX_AI_CALLS_PER_DAY` | AI request caps, defaults 10 per run and 50 per day. |

All variables and development defaults are listed in `.env.example`. Never commit `.env`, database URIs, API keys, or Telegram credentials.

## Render deployment

1. Create the Supabase database and run both migration commands from a trusted local environment. The service intentionally does not run migrations on boot.
2. Connect this repository to Render using `render.yaml`. Set the secret values requested by the blueprint, keep `POSTING_ENABLED=false`, and deploy.
3. Confirm `https://<render-host>/health` returns `{"ok":true,...}` and log into `/admin/login`.
4. Configure the GitHub Actions repository variable `RENDER_URL` and secret `TICK_TOKEN` with matching values. The workflow sends a single `POST /api/tick` every 15 minutes; it does not scrape or publish itself.
5. Add an UptimeRobot HTTP monitor against `/health` with an email contact. Free services can sleep; the startup tick recovers due database work after wake and the owner receives a Telegram DM after a gap over 20 minutes when DM alerts are configured. Keep source and queue limits conservative for the 512 MiB service profile.
6. Only after source previews and private-channel publishing succeed, enable Telegram publishing.

The Render free tier can sleep and restart. The process may be stopped at any point: scheduling state is in Supabase, the startup tick checks overdue work, and each tick bounds catch-up. On SIGTERM/SIGINT the service stops accepting scheduler work, waits up to 9 seconds for an active tick, then closes HTTP. Scheduler and source-run locks renew every one-third of their 10-minute lease; a lost renewal stops further work at the next safe checkpoint. If a process is killed, its unrenewed lock expires within 10 minutes. Any delivery interrupted at an uncertain point is placed in `needs_review` by the 10-minute database lease recovery.

## Vercel frontend

Deploy the same repository to Vercel. `vercel.json` builds `web/dist` and rewrites `/api/*` and `/health` to the Render service, keeping browser calls same-origin so the HttpOnly session cookie works. Replace `bikattech-bot-api.onrender.com` in `vercel.json` if the Render service has a different hostname. Set `PUBLIC_WEB_ORIGIN` on Render to the Vercel production URL. API secrets stay on Render and must never use a `VITE_` prefix.

Cloudflare Pages can serve the same `web/dist` build. For API routes, use a Pages Function at `/api/*` that forwards the request to Render and streams the response back through the Pages origin; preserve `Cookie`, `Set-Cookie`, `Authorization`, and CSRF headers. A static `_redirects` rule is not sufficient for cookie-safe proxying unless the selected Pages configuration supports proxy mode.

## Docker

`docker compose up --build` builds the React site and runs the Express service. The `.env` file supplies runtime settings; Supabase remains the external durable database. Apply migrations separately before first startup. The image runs as the unprivileged `node` user, exposes `/health`, and sets `--max-old-space-size=384` within the 512 MiB container budget.

## Backups and recovery

- Back up Supabase using its dashboard backups or `supabase db dump` / `pg_dump` with a protected database connection. Store dumps encrypted outside this repository and test restore into a separate Supabase project.
- Include application tables (`sources`, `opportunities`, `publish_queue`, `publish_logs`, `runs`, `run_events`, settings, channels, auth sessions, and locks) in recovery planning. Reapply only migrations absent from the restored schema via `npm run migrate`.
- If a deploy is interrupted, redeploy the last healthy image. Queue entries remain in Supabase; inspect `publishing` rows older than 10 minutes and `needs_review` outcomes before retrying.
- If the admin password changes, update the environment and restart. To rotate `SESSION_SECRET`, expect existing sessions to expire and sign in again.
- Job-related run and publish history is retained for at most seven days and 100 newest rows per table. Unresolved delivery state is preserved until it is no longer in flight.

## Resource profile and verification

The deployment profile uses `node --max-old-space-size=384`, a 512 MiB RSS budget, 2 MiB maximum fetched HTML, a single scheduler tick at a time, at most 3 due sources per tick by default, and source-defined item caps (keep these around 20–30). Scraper concurrency is per-host serialized. Response cache is capped at 100 conditional entries. Run records include RSS and heap metrics; the owner is alerted when RSS exceeds 80% of budget.

Run these checks before release:

```powershell
npm test
npm run build:site
npm run load:500
```

The 500-item load script uses in-memory fake items, exercises classification and rendering, and never writes to Supabase or sends Telegram messages. For browser flows run `npm run test:e2e` after installing the Playwright browser.

### Staging sleep and restart acceptance checks

Run these against a staging Supabase project and private Telegram test channel before enabling production publishing:

1. **Simulated three-hour sleep:** backdate a staging source's `next_run_at` by three hours, then call `POST /api/tick`. Confirm the run history advances only up to `MAX_SOURCES_PER_TICK` due sources per tick, each source receives a new `next_run_at`, and repeated ticks drain the backlog without a burst. Queue more than one test delivery and confirm each tick claims at most one.
2. **Graceful restart during a run:** start a long source preview/run, restart the Render staging service from its dashboard, then check the next boot's run history and scheduler heartbeat. The process drains for up to 9 seconds; resumed work should remain represented by database rows and run events.
3. **Interrupted delivery recovery:** in the private test channel, interrupt a multipart delivery during a staging Docker run with `docker kill --signal SIGKILL <container>`. Wait at least 10 minutes, start the container, and run a tick. Confirm the uncertain queue item moves to `needs_review` and is not automatically resent; use the delivery review controls before retrying.
4. **Concurrent trigger:** send ten parallel authenticated `POST /api/tick` requests. They may all return accepted, but run history should show one execution for each due source, enforced by the in-process promise and database lease.
5. **Lease renewal:** run a staging source workload longer than 10 minutes, then submit a second tick while it is still running. Confirm the second tick cannot acquire the scheduler lock, the first run continues with its source lock renewed, and the next tick proceeds after completion.
6. **Health and cookie proxy:** time `/health` repeatedly and confirm it responds without a database read. Through the deployed Vercel URL, log in, refresh to confirm the session cookie persists, and submit one CSRF-protected source edit in staging.

These are manual staging checks. This workspace run did not deploy to Render/Vercel or send Telegram messages.

## Useful endpoints

- `GET /health`: inexpensive deployment health check.
- `GET /ready`: scheduler readiness check; returns `503` while startup is still retrying.
- `GET /api/public/opportunities`: public, short-cache opportunity listings.
- `POST /api/tick`: authenticated scheduler wake-up; it returns after accepting the bounded tick.
- Authenticated `POST /api/sources/:id/test`: safe listing/extraction preview; it does not publish.
