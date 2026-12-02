# BikatTech Jobs

A searchable public catalog of Ethiopian technology jobs, backed by an automated collector, Supabase storage, and optional Telegram publishing. Supabase is the persistent source of truth for jobs, deduplication, publish history, and scheduler locking. The workflow exports a public JSON snapshot for the static website.

For the full local and GitHub Actions setup, previewing, Telegram publishing, source management, and troubleshooting walkthrough, see the [Telegram Automation Setup and Operating Guide](docs/TELEGRAM_AUTOMATION_GUIDE.md).

```
sources.json -> freshness-aware source adapters -> technology listings
             -> freshness-window extraction -> searchable portal and Telegram
```

The automation filters technology roles and sorts eligible jobs newest-first across enabled sources. Listings inside the configured freshness window (default 72 hours) can be published; when a source has no date, the system uses the first time it sees the listing. Gemini is optional; the deterministic extractor works without it. Telegram posts use the BikatTech field order and readable bullets. Long posts are split into ordered messages without clipping source sections, and a direct application button is attached to the **How to Apply** section when a destination is available.

The jobs website also links to [BikatTech CV Studio](https://bikatech-cv-studio.vercel.app/) for creating or improving an application CV. CV Studio is maintained as a separate BikatTech product and is not embedded or cloned into this repository.

## Unattended Telegram automation (recommended)

The `.github/workflows/telegram-automation.yml` workflow runs hourly on GitHub-hosted runners, even when your computer is off. For a no-monthly-cost setup, use a **public GitHub repository**: standard hosted runners are free for public repositories. Scheduled workflows can be delayed by GitHub, so this is periodic best-effort automation—not a guaranteed exact-time service.

Supabase persists deduplication state, jobs, publish history, run history, and a shared run lock. The workflow exports changed job records to `public/data/jobs.json` for the static site. Runs are serialized across GitHub Actions and a local cron process. Listings older than the configured freshness window are excluded; an undated listing is timed from first discovery.

### One-time GitHub setup

1. Create a Supabase project. Set `SUPABASE_URL` to its HTTPS API URL, `SUPABASE_SECRET_KEY` to its server-only secret key, and `SUPABASE_DB_URL` to the PostgreSQL connection URI from **Project Settings → Connect** in your local `.env`. Run `npm run migrate`; it applies pending SQL files, records checksums, and verifies the required tables and lock functions. If the direct database URI is unreachable over IPv6, use the **Session pooler** URI. Keep `SUPABASE_DB_URL` local; it is not needed in GitHub Actions.
2. Push this project to a public GitHub repository, with `.env` excluded. Do not commit API keys, bot tokens, or Supabase keys.
3. In **Settings → Environments → `bt-env`**, add these as environment secrets (the automation job is bound to this environment):
   - `SUPABASE_URL`
   - `SUPABASE_SECRET_KEY` (server-only secret key; never put it in website/client code)
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_CHANNEL_ID` (the numeric channel ID, such as `-100...`; use `@edevelopers` during verification)
   - `TELEGRAM_DM_CHAT_ID` (your private chat ID; never paste it into chat)
   `CHANNEL_HANDLE` must match the configured channel. It is currently set to `@edevelopers`; keep tests on that private channel and do not point the workflow at BikatTech until you intentionally switch both settings. `JOB_TIME_ZONE` defaults to `Africa/Addis_Ababa`.
   `GEMINI_API_KEY` is optional; the automation can filter clear technology-role titles and build a source-linked post without Gemini. Add the key only if you want AI extraction when available.
   The workflow sends each published job to this private chat as well as the channel. Start `@bikatTech_bot`, obtain your numeric private chat ID from your bot updates, and add it as `TELEGRAM_DM_CHAT_ID` under `bt-env`. Never paste it into chat or logs.
4. Keep the repository variable `ENABLE_TELEGRAM_POSTING` unset or set to `false` until the bot has been confirmed as an administrator with **Post Messages** enabled.
5. Open **Actions → BikatTech Telegram automation → Run workflow** and run with **Preview only** checked. It fetches live pages and prints eligible posts inside the freshness window without sending or saving state.
6. To verify bot permissions without scraping or posting, run with **Check Telegram channel only** checked. This verifies both the channel admin permission and the configured private chat. If it fails, fix the relevant configuration and retry.
7. To test real delivery, check **Allow this manual run to publish** while the channel is still `@edevelopers`. The workflow only publishes technology listings inside the freshness window. After testing, scheduled runs can publish up to `MAX_POSTS_PER_RUN` jobs (default `2`) per hourly cycle by setting `ENABLE_TELEGRAM_POSTING` to `true`.

`GEMINI_ENABLED` defaults to `true`; if Gemini is unavailable or its quota is exhausted, a configured OpenRouter model is tried before the local rule-based extractor. OpenRouter is an optional inference API fallback, not a model-training service; its free model routing and quotas are best-effort. Without either AI provider, the deterministic extractor still runs. `MAX_AI_JOBS_PER_RUN` limits AI-classified listings (default `5`); `MAX_RULE_CANDIDATES_PER_RUN` limits rule-filtered listings (default `50`). The workflow caps each run at 30 minutes. A Telegram network timeout can still be ambiguous if Telegram accepted a message but the runner never received its response; check the channel before manually retrying such a run.

The currently enabled job sources are GeezJobs, EthioJobs, and EthioTechJobs. HahuJobs returned no listings, PAMJobs returned HTTP 522, and Afriwork was unreachable during live inspection, so those sources remain disabled rather than silently pretending to cover them.

The scheduled workflow requires the GitHub repository and Actions secrets to be configured; it cannot run from a local folder alone. Do not add a workflow that prints secrets or include `.env` in a public commit.

To publish the static catalog, first enable GitHub Pages under **Settings → Pages** with **GitHub Actions** as the build source, then add the repository Actions variable `ENABLE_GITHUB_PAGES=true`. The Pages workflow stays skipped until that variable is enabled.

To re-fetch source details for the existing public catalog and import/refresh those records in Supabase without posting to Telegram, preview first and then run:

```powershell
npm run refresh-catalog -- --dry-run --no-ai
npm run refresh-catalog -- --no-ai
```

The refresh rejects generic career guides and account application dashboards as direct application links, preserves the existing listing age, and updates the public snapshot from the database. Omit `--no-ai` to use configured Gemini/OpenRouter extraction as well as deterministic source parsing.

## 1. Get credentials
1. **Gemini key (optional)**: https://aistudio.google.com/apikey. Without it, clear technology-role titles are checked and rendered with the source listing as the authority.
   **OpenRouter (optional fallback)**: set `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` to use an OpenRouter model if Gemini is unavailable. OpenRouter performs prompt-based extraction; it does not train a custom model. Its free-model availability and limits can change.
2. **Telegram is optional for catalog collection.** To publish posts, create a bot with @BotFather, add it as a channel administrator with "Post messages" permission, and set its token and channel ID in `.env`. To also receive private copies, start `@bikatTech_bot`, get your private chat ID with the helper command above, and set `TELEGRAM_DM_ENABLED=true` and `TELEGRAM_DM_CHAT_ID` in `.env`.
3. Run `npm run check-channel` before enabling automation. It performs read-only Telegram checks and will not send a test message; when private delivery is enabled, it verifies the configured private destination too.

## Project structure

```text
public/                  Static portal UI and published JSON catalog
src/
  integrations/          Gemini/OpenRouter extraction and Telegram Bot API
  jobs/                  Job record model and collection pipeline
  presentation/          Telegram post renderer
  sources/               HTML, RSS, and public Telegram adapters
  storage/               Persistent catalog and seen-listing stores
  web/                   Public static serving and authenticated admin routes
  config.js              Environment configuration and validation
  server.js              Local HTTP server and scheduler
scripts/                 Automation runner, Telegram preflight, migrations, and static build
.github/workflows/       GitHub Pages and scheduled Telegram automation
```

## Run locally (Windows)

In PowerShell:
```powershell
npm install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Set the HTTPS `SUPABASE_URL`, the server-only `SUPABASE_SECRET_KEY`, `SUPABASE_DB_URL`, and a strong `ADMIN_PASSWORD` in `.env`. If `.env` already exists, keep it and add only missing settings from `.env.example`; do not overwrite your credentials. Add Gemini and Telegram values only if you intend to use those integrations. Apply database changes with:

```powershell
npm run migrate
```

The migration command connects directly to Postgres using `SUPABASE_DB_URL`; the application uses the HTTPS API URL in `SUPABASE_URL`. Do not put the database connection URI in `SUPABASE_URL`. The append-only reliability migration adds opportunity and run history tables. After applying it, `npm run migrate-opportunities` copies legacy catalog and seen-listing records into the new table. The import is idempotent and insert-only; review its output before switching automation to the new repositories.

### Collect jobs without publishing to Telegram

This mode collects clear technology-role listings with the rule-based filter and can use Gemini for richer extraction when enabled and available. It saves the catalog and deduplication state in Supabase, but does not require Telegram credentials or send channel messages:
```dotenv
DRY_RUN=false
POSTING_ENABLED=false
MAX_AI_JOBS_PER_RUN=5
```

Start the app with `npm start`. The public portal is at http://localhost:3000 and the password-protected local admin page is at http://localhost:3000/admin. In `SCHEDULER_MODE=node-cron`, collection starts after 10 seconds and follows `SCHEDULER_CRON` (default hourly). Set `SCHEDULER_MODE=github-actions` to run the web admin without starting another recurring scheduler. Keep `HOST=127.0.0.1`; do not expose the admin page directly to the internet. The admin form creates structured job posts and sends them through the same formatter and delivery/audit path as automation.

`MAX_AI_JOBS_PER_RUN` caps Gemini-classified listings per cycle to help control free-tier usage. Increase it only after confirming your account limits and the extraction quality.

For recurring collection while your Windows account is signed in, create a Task Scheduler task that runs `node.exe` with argument `src\server.js`, sets **Start in** to the project folder, and triggers **At log on**. Configure it not to start a second copy if one is already running. The computer must remain on and online; this is free local automation, not an always-on cloud service.

### Enable Telegram publishing locally

After inspecting the catalog and (optionally) a no-send AI preview, add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHANNEL_ID`, enable private delivery with `TELEGRAM_DM_ENABLED=true`, and set the private `TELEGRAM_DM_CHAT_ID`, then set:
```dotenv
POSTING_ENABLED=true
DRY_RUN=false
```

Freshness defaults to 72 hours (`FRESHNESS_HOURS`) and can be overridden per source in `sources.json` with `freshness_hours`. An undated listing uses its recorded first-seen time.

`DRY_RUN=true` is a no-persistence preview: it does not save catalog or seen state and does not send automated Telegram posts. It still fetches sources and may call Gemini.

## Public static hosting

The portal and its data are static; no paid web server or database is required to serve them:
```powershell
npm run build:site
```

The generated site is in `dist/`. The included GitHub Actions workflow publishes it to GitHub Pages on pushes to `main` or by manual workflow dispatch. In the repository settings, enable Pages with **GitHub Actions** as the deployment source.

The collector exports updated public job records to `public/data/jobs.json`. The scheduled workflow commits this public snapshot when it changes; the Pages workflow then rebuilds the portal. The public repository exposes its source code and job catalog, but must never contain `.env`, API keys, Supabase keys, or bot tokens.

Scheduled collection runs through GitHub Actions and does not require your Windows computer to stay online. Scheduled runs are best-effort and require the `bt-env` secrets and repository posting variable described above.

Source settings in `sources.json`:

| Field | Purpose |
|---|---|
| `url` | Listing page, RSS/Atom feed, or `https://t.me/s/<channel>` |
| `type` | `html`, `rss`, `telegram` (RSS/HTML auto-detection if omitted) |
| `linkSelector` | Optional CSS selector for job-card links |
| `linkPattern` | Optional regex for allowed URL paths |
| `contentSelector` | Optional selector for detail-page text |
| `enabled` | Set to `false` to skip a source |

`RESOURCE_URL` adds extra source URLs (comma-separated). Check each platform's rules before scraping and reposting, and keep original source links visible.

## Configuration

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Optional primary AI extraction key |
| `GEMINI_ENABLED` | Use Gemini when available (default `true`) |
| `OPENROUTER_API_KEY` | Optional OpenRouter fallback key |
| `OPENROUTER_ENABLED` | Enable OpenRouter fallback when a key is configured (default `true`) |
| `OPENROUTER_MODEL` | OpenRouter model identifier (default `openrouter/free`; availability is provider-dependent) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHANNEL_ID` | Required only when `POSTING_ENABLED=true` |
| `TELEGRAM_DM_ENABLED` | Send each automated post to the configured private chat as well (default disabled) |
| `TELEGRAM_DM_CHAT_ID` | Numeric private chat ID; required when private delivery is enabled |
| `ADMIN_PASSWORD`, `ADMIN_USER` | Local admin authentication |
| `SUPABASE_URL` | Supabase project URL, required for persistent automation |
| `SUPABASE_SECRET_KEY` | Server-only Supabase secret key (or `SUPABASE_SERVICE_ROLE_KEY`); never expose to browser code |
| `SUPABASE_DB_URL` | Local-only PostgreSQL connection URI used by `npm run migrate`; do not add it to GitHub Actions |
| `SCHEDULER_MODE` | `node-cron` for local scheduling or `github-actions` when GitHub Actions is the scheduler |
| `SCHEDULER_CRON` | Local node-cron expression (default `0 * * * *`) |
| `POSTING_ENABLED` | Publish automatically to Telegram (default disabled) |
| `DRY_RUN` | Preview only; no catalog/state persistence and no automated send |
| `MAX_AI_JOBS_PER_RUN` | Gemini extraction calls per run (default `5`) |
| `MAX_RULE_CANDIDATES_PER_RUN` | Rule-filtered candidates processed per run (default `50`) |
| `FRESHNESS_HOURS` | Default publication freshness window (default `72`) |
| `MAX_POSTS_PER_RUN` | Telegram post cap per run (default `5`) |
| `MAX_LINKS_PER_SOURCE` | Fresh listing cap per source (default `100`) |
| `JOB_TIME_ZONE` | Time zone used when parsing relative source dates (default `Africa/Addis_Ababa`) |
| `JOB_CATALOG_FILE` | Public catalog path (default `./public/data/jobs.json`) |
| `GEMINI_MODEL` | Model name (default `gemini-3.8-flash`) |
| `HOST`, `PORT` | Local bind address and port (defaults `127.0.0.1`, `3000`) |
| `CHANNEL_HANDLE` | Telegram channel name used in generated posts |
| `RESOURCE_URL` | Optional comma-separated source URLs |
