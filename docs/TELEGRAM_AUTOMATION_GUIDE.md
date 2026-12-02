# BikatTech Telegram Automation: Setup and Operating Guide

This guide covers setting up, previewing, operating, and troubleshooting the job collector and Telegram publisher. The recommended unattended setup uses GitHub Actions for scheduling and Supabase for persistent storage. Both offer free tiers, but quotas and availability can change; scheduled runs are best-effort, not a guaranteed-time service.

## What the system does

1. Reads enabled source definitions from `sources.json` and fetches their listing and detail pages.
2. Accepts listings within the default 72-hour freshness window. A listing without a source date is aged from its first-seen time; `FRESHNESS_HOURS` and per-source `freshness_hours` can change the window.
3. Filters for technology roles. Gemini extraction is optional; the deterministic rule-based extractor works without an API key.
4. Saves job records, deduplication state, delivery progress, and publish history in Supabase when not in preview mode.
5. Publishes to the configured Telegram channel when publishing is enabled. A private copy can also be sent when direct-message delivery is enabled.

Listings that are expired, outside the freshness window, non-technology, or already processed are not posted by the scheduled collector. An administrator can use the manual-post form for an individually reviewed post; that is an intentional override of automated freshness and role filters.

Long posts are split into ordered Telegram messages rather than clipped. A direct application URL is kept separate from the source listing URL, when one is found, and is shown as **Apply Here**. The collector looks for explicit application links, resolves supported redirects, checks application-like URL paths, application data attributes, form-action controls, structured JobPosting URLs, and application contacts near the instructions. It does not invent an application link; when no application path is available, it labels the source listing as the fallback destination.

For multipart delivery, the system stores progress after each Telegram API call and resumes at the first part whose delivery was not confirmed. Telegram does not provide an idempotency key for sending messages: if Telegram accepts a message but its response is lost, that single uncertain part may be repeated on retry. Check the channel before manually retrying a run with a network timeout.

## Free deployment choices

### Recommended: GitHub Actions + Supabase

- GitHub Actions runs the hourly workflow while your computer is off. For public repositories, standard GitHub-hosted runners are generally free; private-repository allowances depend on your account. GitHub can delay scheduled jobs.
- Supabase stores the collector's state. Free-project limits and inactivity policies may change; check your project dashboard.
- Gemini is optional. Set `GEMINI_ENABLED=false` to use the local rule-based extractor without AI requests.

The website can be hosted as a static GitHub Pages site. This is separate from the collector: the site can remain public while publishing to Telegram is disabled.

### Local Windows scheduler

Run the app on a computer that stays powered on and connected to the internet. Use `SCHEDULER_MODE=node-cron`, then optionally configure Windows Task Scheduler to start the app at sign-in. This avoids hosted compute, but it is not unattended while the computer is off.

## 1. Prepare the project

Install Node.js `20.18.1` or later and Git. Open PowerShell in the repository folder:

```powershell
npm install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

If `.env` already exists, keep it and add only missing settings. Do not overwrite credentials. `.env` is local-only and must never be committed or pasted into messages, screenshots, or logs.

## 2. Create and migrate the Supabase database

1. Create a Supabase project.
2. From **Project Settings → API**, copy the HTTPS project root URL (no `/rest/v1` suffix, query, or extra path) and server-only secret key into `.env`:

   ```dotenv
   SUPABASE_URL=https://your-project-ref.supabase.co
   SUPABASE_SECRET_KEY=your-server-only-secret
   ```

   Keep the secret key on the server only. Never put it in `public/`, browser JavaScript, GitHub Pages, or a public issue.
3. From **Project Settings → Connect**, copy the full PostgreSQL connection URI into `SUPABASE_DB_URL`. It must use TLS (`sslmode=require`). Use the Session pooler URI if your network cannot reach the direct database host over IPv6.
4. Add a strong, unique `ADMIN_PASSWORD` and optionally change `ADMIN_USER`.
5. Apply pending migrations:

   ```powershell
   npm run migrate
   ```

The migration runner applies numbered SQL migrations in order, records checksums, and verifies the required schema. Re-running it is safe: an already-current database reports that it is up to date. Do not edit a migration that has already been applied; create a new numbered migration instead. `SUPABASE_DB_URL` is used only by the local migration command and is not required in GitHub Actions.

## 3. Configure Telegram safely

1. Create a bot with [@BotFather](https://t.me/BotFather) and save its token in `.env` as `TELEGRAM_BOT_TOKEN`.
2. Add the bot to the test channel as an administrator with **Post Messages** permission.
3. Set `TELEGRAM_CHANNEL_ID` to the numeric channel ID (often beginning with `-100`). Keep `CHANNEL_HANDLE` set to the matching public channel handle. The checked-in Actions workflow is configured for the private test channel `@edevelopers`; verify both settings before any change.
4. Keep `POSTING_ENABLED=false` while setting up. Check permissions without sending a test post:

   ```powershell
   npm run check-channel
   ```

5. To receive private copies, start a conversation with your bot, set `TELEGRAM_DM_ENABLED=true`, and configure the numeric private chat ID as `TELEGRAM_DM_CHAT_ID`. The preflight checks this private destination when DM delivery is enabled. Keep the ID private.

Do not use the public BikatTech channel for initial tests. Do not enable posting until the channel ID, handle, bot permissions, and source preview have all been checked.

## 4. Preview without saving or posting

For a no-send preview, use these values in `.env`:

```dotenv
DRY_RUN=true
POSTING_ENABLED=false
GEMINI_ENABLED=false
```

Then run:

```powershell
npm run run-automation
```

This fetches live sources and prints eligible post previews, but does not save catalog or seen-listing state and does not send Telegram messages. If Supabase is configured, it may read seen-listing keys to avoid previewing previously processed jobs; it does not write them. With Gemini disabled, the preview does not call the AI API. Because the collector only accepts verifiably same-day posts, a preview with no eligible listings may be correct.

The GitHub Actions workflow also has a **Preview only** option for manual runs. Check that option and leave **Allow this manual run to publish** unchecked.

## 5. Collect without Telegram publishing (optional)

To persist the catalog without sending channel posts:

```dotenv
DRY_RUN=false
POSTING_ENABLED=false
SCHEDULER_MODE=node-cron
```

Start the app:

```powershell
npm start
```

The app starts a collection run shortly after startup and then follows `SCHEDULER_CRON` (hourly by default). Open `http://localhost:3000/admin` to inspect run status and `http://localhost:3000` for the public site. Keep `HOST=127.0.0.1`; do not expose the admin service directly to the internet.

To use the admin page without starting a local recurring schedule, set `SCHEDULER_MODE=github-actions`. The app will serve the pages but will not schedule background collection.

## 6. Enable publishing

Before enabling automatic sends:

1. Review the no-send preview and verify source pages and dates.
2. Run `npm run check-channel` and confirm the bot is an administrator with posting permission.
3. Confirm `TELEGRAM_CHANNEL_ID` and `CHANNEL_HANDLE` both refer to `@edevelopers`.
4. Confirm the direct-message chat ID if private delivery is enabled.
5. Start with a low `MAX_POSTS_PER_RUN` value.

Then configure:

```dotenv
DRY_RUN=false
POSTING_ENABLED=true
```

Start the app locally with `npm start`, or use the Actions workflow below. The automated collector continues to enforce its technology-role and same-day publication filters. It posts nothing when no listing qualifies.

### Manual administrator post

With the app running, sign in at `http://localhost:3000/admin`. The compose form accepts a manually reviewed listing, formats it using the same renderer, saves it to the catalog, and sends it through the same progress-tracked delivery path. Provide the source listing URL and, if available, its separate direct application URL. Manual posts do not receive the collector's automatic date or technology-role screening, so verify their accuracy and permissions yourself.

## 7. Configure unattended GitHub Actions

1. Push the project to GitHub. A public repository can use standard hosted runners without consuming private-repository Actions minutes under GitHub's current policy; verify the latest account limits. Never commit `.env` or credentials.
2. In **Settings → Environments**, create or use the environment named `bt-env`.
3. Add these environment secrets:
   - `SUPABASE_URL`
   - `SUPABASE_SECRET_KEY`
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_CHANNEL_ID` (numeric ID of `@edevelopers` during verification)
   - `TELEGRAM_DM_CHAT_ID` (only needed while the workflow's DM delivery is enabled)
   - `GEMINI_API_KEY` (optional)
   - `OPENROUTER_API_KEY` (optional AI fallback)
4. Add repository variables only when needed:
   - `GEMINI_ENABLED=false` to disable Gemini.
   - `OPENROUTER_ENABLED=false` to disable the OpenRouter fallback.
   - `OPENROUTER_MODEL` to select a currently available OpenRouter model. The default `openrouter/free` uses OpenRouter's free-model routing when available.
   - `ENABLE_TELEGRAM_POSTING=true` to allow scheduled runs to publish.
   - `MAX_POSTS_PER_RUN`, `MAX_AI_JOBS_PER_RUN`, or `MAX_RULE_CANDIDATES_PER_RUN` to tune documented limits.
5. Open **Actions → BikatTech Telegram automation → Run workflow**:
   - Use **Preview only** for a no-save, no-send preview.
   - Use **Check Telegram channel only** for a read-only permission check.
   - Leave **Allow this manual run to publish** unchecked until you intentionally want a real channel send.
6. To enable automatic hourly posting, set `ENABLE_TELEGRAM_POSTING=true`. The checked-in workflow uses `@edevelopers`; do not change it to a public channel until that is an intentional, verified decision.

The scheduled workflow uses GitHub Actions and does not require `npm run migrate` on the runner; the database must already be migrated from your local machine. The workflow does not need `SUPABASE_DB_URL`. Its scheduled trigger is best-effort and may be delayed or dropped by GitHub under load.

### Optional OpenRouter AI fallback

OpenRouter is an API gateway for model inference, not a model-training service. No custom training is needed: the extractor sends the same structured extraction instructions and public listing text to the selected model. When Gemini fails or reaches quota, the automation tries OpenRouter if `OPENROUTER_API_KEY` is configured and enabled; if that also fails, it uses the local rule-based extractor. You can also leave Gemini disabled to use configured OpenRouter as the AI provider.

Add `OPENROUTER_API_KEY` as a local `.env` value or GitHub Actions environment secret. Set `OPENROUTER_MODEL` locally or as a repository variable; the default is `openrouter/free`. Free model routing, rate limits, and uptime are controlled by OpenRouter and can change, so this fallback is not a guarantee of uninterrupted AI extraction. The extractor never needs OpenRouter to continue collecting when the service is unavailable. Job descriptions are sent to whichever AI provider is used; keep API keys private and review the provider's data terms.

## 8. Publish the static website (optional)

The public portal is static. Enable GitHub Pages with **GitHub Actions** as the build source, then enable the repository variable `ENABLE_GITHUB_PAGES=true`. The included Pages workflow builds and publishes the site. The automation workflow updates the public job snapshot when it changes.

You can also build locally:

```powershell
npm run build:site
```

The generated site is written to `dist/`. Treat the published catalog and source repository as public; never place secrets or private chat identifiers there.

## 9. Manage sources and limits

Enabled platforms and selectors are configured in `sources.json`. Each source can specify:

| Property | Meaning |
|---|---|
| `name` | Short source identifier used in logs |
| `type` | `html`, `rss`, or `telegram` |
| `url` | Listing page, feed, or public Telegram channel |
| `linkSelector` | Optional CSS selector for listing links |
| `linkPattern` | Optional regular expression for allowed detail-page paths |
| `contentSelector` | Optional CSS selector for job detail text |
| `allowExternal` | Whether listing links may leave the source's host |
| `enabled` | Set to `false` to disable a source |

`RESOURCE_URL` can add comma-separated ad-hoc URLs. Check each site's terms and robots policy before collecting or reposting its content. The publisher respects robots.txt and retains source attribution in the catalog.

Common operating limits:

| Variable | Default | Purpose |
|---|---:|---|
| `MAX_POSTS_PER_RUN` | `5` locally, `2` in Actions | Maximum eligible jobs posted in one run |
| `MAX_LINKS_PER_SOURCE` | `100` | Fresh source links examined per run |
| `MAX_AI_JOBS_PER_RUN` | `5` | Gemini extraction calls per run |
| `MAX_RULE_CANDIDATES_PER_RUN` | `50` | Candidate processing cap |
| `OPENROUTER_ENABLED` | `true` | Try OpenRouter when its API key is configured |
| `OPENROUTER_MODEL` | `openrouter/free` | OpenRouter model or free-model router identifier |
| `JOB_TIME_ZONE` | `Africa/Addis_Ababa` | Time zone for the same-day publication gate |
| `SCHEDULER_CRON` | `0 * * * *` | Local `node-cron` schedule |
| `HOST`, `PORT` | `127.0.0.1`, `3000` | Local web bind address and port |

`DRY_RUN=true` is a no-persistence preview. `POSTING_ENABLED=false` collects without channel sends when the app is running in non-preview mode. Gemini can be disabled independently with `GEMINI_ENABLED=false`.

Before deploying code changes, run the focused automated checks:

```powershell
npm test
npm run build:site
```

To re-fetch source details for existing jobs and import the checked records into Supabase without Telegram delivery, preview first:

```powershell
npm run refresh-catalog -- --dry-run --no-ai
npm run refresh-catalog -- --no-ai
```

Omit `--no-ai` to also use configured Gemini/OpenRouter extraction. This refresh preserves each entry's original catalog age and never sends Telegram messages. It only uses the live source's current detail page; unavailable or unconfirmed listings are preserved unchanged rather than guessed.

## Troubleshooting

| Symptom | Check |
|---|---|
| `SUPABASE_DB_URL is required` | Set the full PostgreSQL URI locally and rerun `npm run migrate`. |
| Database host timeout or IPv6 error | Copy the Supabase Session pooler URI from **Project Settings → Connect**, preserving `sslmode=require`. |
| Missing database objects | Run `npm run migrate` and check for the first SQL error in the output. |
| Bot cannot be verified as administrator | Confirm the channel ID and handle, then re-add the bot as an administrator with **Post Messages** permission. Run `npm run check-channel` again. |
| No job appears in a run | Inspect Actions logs or the local console. The listing may be old, undated, non-technology, already processed, or the source may be unavailable. No qualifying listing means no post. |
| Source returns zero listings or errors | Check the source URL and selectors in `sources.json`; platforms can change markup or temporarily block requests. Disable a broken source rather than treating an empty result as success. |
| Apply button is absent | The source may not expose a distinct HTTP(S) application URL. The post includes extracted instructions or contacts; if no application path exists, it labels the source listing as the fallback. Review the source before manually adding a direct URL. |
| A post was split into multiple messages | This is expected for long listings; all chunks are sent in order. The buttons appear on the chunk containing the end of **How to Apply**. |
| Delivery was interrupted | The next run resumes confirmed progress automatically. If a timeout occurred after Telegram accepted a message but before the response reached the app, check the channel for that uncertain chunk before retrying. |
| No GitHub schedule run appears at the exact hour | Scheduled Actions are best-effort. Check **Actions**, workflow status, repository settings, `bt-env` secrets, and whether scheduled workflows are enabled. |
| Admin page returns an authentication prompt | Use `ADMIN_USER` and `ADMIN_PASSWORD` from the local `.env`; keep the app bound to localhost. |
| Port 3000 is already in use | Set another `PORT` in `.env` and restart the app. |

Do not paste tokens, passwords, database URIs, secret keys, or private Telegram IDs into logs or support requests. Share only the error text with secrets removed.
