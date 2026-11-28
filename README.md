# BikatTech Jobs

A searchable public catalog of Ethiopian technology jobs, backed by an automated collector and optional Telegram publishing. The public website is static; job data is stored in `public/data/jobs.json`, so the portal can be served locally or published on GitHub Pages without a paid web server.

```
sources.json -> source adapters -> relevance pre-filter -> Gemini extraction
             -> normalized job catalog -> static searchable portal
                                      \-> optional Telegram publisher
```

Gemini extracts facts; the portal and Telegram message layouts are rendered by code. Job records retain source links and are deduplicated by normalized title and company.

The jobs website also links to [BikatTech CV Studio](https://bikatech-cv-studio.vercel.app/) for creating or improving an application CV. CV Studio is maintained as a separate BikatTech product and is not embedded or cloned into this repository.

## Unattended Telegram automation (recommended)

The `.github/workflows/telegram-automation.yml` workflow runs on GitHub-hosted runners every three hours, even when your computer is off. For a no-monthly-cost setup, use a **public GitHub repository**: standard hosted runners are free for public repositories. Scheduled workflows can be delayed by GitHub, so this is periodic best-effort automation—not a guaranteed exact-time service.

The workflow persists deduplication state in `automation-state/seen.json` and any new catalog records in `public/data/jobs.json`. Runs are serialized, and the first successful run is seed-only: it records current source listings and sends no jobs. When posting is disabled, later scheduled runs skip without marking new listings consumed.

### One-time GitHub setup

1. Push this project to a public GitHub repository, with `.env` excluded. Do not commit API keys, bot tokens, or the local `data/` directory.
2. In **Settings → Environments → `bt-env`**, add these as environment secrets (the automation job is bound to this environment):
   - `GEMINI_API_KEY`
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_CHANNEL_ID` (the numeric channel ID, such as `-100...`)
   The initial seed-only run does not call Gemini or Telegram, but these secrets are needed for AI previews, channel checks, and publishing.
3. Keep the repository variable `ENABLE_TELEGRAM_POSTING` unset or set to `false` until the bot has been confirmed as an administrator with **Post Messages** enabled.
4. Open **Actions → BikatTech Telegram automation → Run workflow** and leave **Allow this manual run to publish** unchecked. This first run only seeds current listings. Confirm it completed and committed `automation-state/seen.json`.
5. To test real listings without sending or saving anything, run the workflow with **Preview only** checked. It fetches live job pages, uses Gemini, and prints formatted posts in the Actions log.
6. To verify bot permissions without scraping or posting, run with **Check Telegram channel only** checked. If it fails, fix the bot administrator permissions and retry.
7. To enable automatic scheduled posting, set repository variable `ENABLE_TELEGRAM_POSTING` to `true`. Scheduled runs then publish up to `MAX_POSTS_PER_RUN` jobs (default `2`) per cycle. Manual runs still require the explicit **Allow this manual run to publish** checkbox.

`MAX_AI_JOBS_PER_RUN` defaults to `5`. The workflow uses `gemini-3.8-flash`, caps each run at 30 minutes, and commits dedupe state after the run. Failed source or AI processing is visible in the Actions log; failed jobs are not marked as successfully posted and can be retried on a later run. A Telegram network timeout can still be ambiguous if Telegram accepted a message but the runner never received its response; check the channel before manually retrying such a run.

The scheduled workflow requires the GitHub repository and Actions secrets to be configured; it cannot run from a local folder alone. Do not add a workflow that prints secrets or include `.env` in a public commit.

To publish the static catalog, first enable GitHub Pages under **Settings → Pages** with **GitHub Actions** as the build source, then add the repository Actions variable `ENABLE_GITHUB_PAGES=true`. The Pages workflow stays skipped until that variable is enabled.

## 1. Get credentials
1. **Gemini key**: https://aistudio.google.com/apikey (used for classification and extraction).
2. **Telegram is optional for catalog collection.** To publish posts, create a bot with @BotFather, add it as a channel administrator with "Post messages" permission, and set its token and channel ID in `.env`.
3. Run `npm run check-channel` before enabling automation. It performs read-only Telegram checks and will not send a test message.

## Project structure

```text
public/                  Static portal UI and published JSON catalog
src/
  integrations/          Gemini extraction and Telegram Bot API
  jobs/                  Job record model and collection pipeline
  presentation/          Telegram post renderer
  sources/               HTML, RSS, and public Telegram adapters
  storage/               Persistent catalog and seen-listing stores
  web/                   Public static serving and authenticated admin routes
  config.js              Environment configuration and validation
  server.js              Local HTTP server and scheduler
scripts/                 Source debugger, automation runner, channel check, and static build
test/                    Offline automated tests
.github/workflows/       GitHub Pages, CI, and scheduled Telegram automation
```

## Run locally (Windows)

In PowerShell:
```powershell
npm install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Set `GEMINI_API_KEY` and a strong `ADMIN_PASSWORD` in `.env`. If `.env` already exists, keep it and add only missing settings from `.env.example`; do not overwrite your credentials. Add `JOB_CATALOG_FILE=./public/data/jobs.json` if your existing `.env` predates the catalog feature.

### Collect jobs without publishing to Telegram

This is the recommended first live mode. It uses Gemini to classify/extract jobs, saves the catalog and deduplication state, but does not require Telegram credentials or send channel messages:
```dotenv
DRY_RUN=false
POSTING_ENABLED=false
SEED_ON_FIRST_RUN=false
MAX_AI_JOBS_PER_RUN=5
```

Start the app with `npm start`. The public portal is at http://localhost:3000 and the password-protected local admin page is at http://localhost:3000/admin. The collector starts after 10 seconds and then follows `POSTING_INTERVAL_HOURS`. Keep `HOST=127.0.0.1`; do not expose the admin page directly to the internet.

`MAX_AI_JOBS_PER_RUN` caps Gemini-classified listings per cycle to help control free-tier usage. Increase it only after confirming your account limits and the extraction quality.

For recurring collection while your Windows account is signed in, create a Task Scheduler task that runs `node.exe` with argument `src\server.js`, sets **Start in** to the project folder, and triggers **At log on**. Configure it not to start a second copy if one is already running. The computer must remain on and online; this is free local automation, not an always-on cloud service.

### Enable Telegram publishing locally

After inspecting the catalog and (optionally) a no-send AI preview, add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHANNEL_ID`, then set:
```dotenv
POSTING_ENABLED=true
DRY_RUN=false
SEED_ON_FIRST_RUN=true
```

The first cycle seeds current source links without posting them. After that, new relevant listings can be posted. Catalog-only listings already marked as seen are not automatically back-posted; use the admin form for a deliberate manual post.

`DRY_RUN=true` is a no-persistence preview: it does not save catalog or seen state and does not send automated Telegram posts. It still fetches sources and may call Gemini.

## Public static hosting

The portal and its data are static; no paid web server or database is required to serve them:
```powershell
npm run build:site
```

The generated site is in `dist/`. The included GitHub Actions workflow publishes it to GitHub Pages on pushes to `main` or by manual workflow dispatch. In the repository settings, enable Pages with **GitHub Actions** as the deployment source.

The local collector writes updated public job records to `public/data/jobs.json`. To publish those updates, commit and push that file; the Pages workflow then rebuilds the portal. This repository folder is not currently connected to a Git remote, so nothing has been published. The public repository will expose its source code and job catalog, but must never contain `.env`, API keys, or bot tokens.

This deployment publishes the website only. Scheduled collection still runs on your Windows computer, which must be online. Automatic cloud collection can be added later with a separate scheduled workflow and explicit secret/state setup; it is not silently enabled here.

## Verify sources before relying on them

```powershell
npm run test-source
npm run test-source -- geezjobs
npm run test-source -- geezjobs --ai
```

The `--ai` option consumes Gemini quota but never sends a Telegram post. The enabled GeezJobs, EthioJobs, and EthioTechJobs sources have been checked for listing links and detail text. HahuJobs returned no links and PamJobs timed out during the initial check, so both remain disabled pending re-verification.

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
| `GEMINI_API_KEY` | Required for collection and extraction |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHANNEL_ID` | Required only when `POSTING_ENABLED=true` |
| `ADMIN_PASSWORD`, `ADMIN_USER` | Local admin authentication |
| `POSTING_INTERVAL_HOURS` | Scheduler interval (default `3`) |
| `POSTING_ENABLED` | Publish automatically to Telegram (default disabled) |
| `DRY_RUN` | Preview only; no catalog/state persistence and no automated send |
| `MAX_AI_JOBS_PER_RUN` | Gemini candidate cap per run (default `5`) |
| `MAX_POSTS_PER_RUN` | Telegram post cap per run (default `5`) |
| `MAX_LINKS_PER_SOURCE` | Fresh listing cap per source (default `25`) |
| `SEED_ON_FIRST_RUN` | Record current listing URLs without sending them |
| `JOB_CATALOG_FILE` | Public catalog path (default `./public/data/jobs.json`) |
| `DATA_DIR` | Seen-state directory (default `./data`) |
| `GEMINI_MODEL` | Model name (default `gemini-3.8-flash`) |
| `HOST`, `PORT` | Local bind address and port (defaults `127.0.0.1`, `3000`) |
| `CHANNEL_HANDLE` | Telegram channel name used in generated posts |
| `CV_STUDIO_URL` | CV Studio recommendation URL (default `https://bikatech-cv-studio.vercel.app`) |
| `RESOURCE_URL` | Optional comma-separated source URLs |

`npm test` runs offline tests for seeding and catalog persistence. It does not call Gemini, Telegram, or live job sites.
