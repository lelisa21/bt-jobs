# BikatTech automation guide

The backend process owns collection and scheduling. Supabase holds source definitions, per-source run intervals and health, opportunity state, delivery history, and locks. GitHub Actions only sends a backup tick request; it does not scrape sources or publish messages.

## Configure the backend

1. Create a Supabase project. Put its HTTPS project URL in `SUPABASE_URL`, its server-only key in `SUPABASE_SECRET_KEY`, and the TLS PostgreSQL connection URI in `SUPABASE_DB_URL`.
2. Set a strong `ADMIN_PASSWORD` and a long random `TICK_TOKEN` in `.env`. Keep this file private.
3. Run the numbered migrations and import legacy records:

   ```powershell
   npm run migrate
   npm run migrate-opportunities
   ```

4. Start the server with `npm start`. At first boot it imports any source names missing from the database. It starts a tick immediately and checks again every 60 seconds.
5. Configure the backup GitHub workflow with repository variable `RENDER_URL` and secret `TICK_TOKEN`. The workflow calls `POST /api/tick` every 15 minutes. It needs no Supabase or Telegram credentials.

`GET /health` is intended for uptime monitoring and does not query Supabase. The server binds to `0.0.0.0` by default; protect the admin interface with a unique password and place the service behind HTTPS.

## Sources

Source records are stored in Supabase after initial seeding. `sources.json` is not re-imported over existing names, so edits there do not overwrite database-managed settings.

Supported adapters are `html`, `rss`, `telegram`, `api`, `afriwork`, and `sitemap`. Each source can set `enabled`, `categories`, `interval_minutes`, `max_items_per_run`, `freshness_hours`, `publication_window` (`today` by default or `rolling_24h`), `respect_robots`, and adapter-specific config. Collection requires an explicit publication date; first-seen time is not a fallback. Old known listings are filtered before detail requests, and undated listings are checked once at the detail page before being marked handled. API sources map nested JSON using `itemsPath`, `urlPath`, `titlePath`, `textPath`, `publishedAtPath`, and `applyUrlPath`. Sitemap sources can filter URL paths with `linkPattern`.

The reviewed source list enables EthioJobs, Opportunity Alerts, and Afriwork at a 15-minute interval. EthioJobs uses the supplied IT, Technology, and Security category URL, while the current-day date gate and technology classifier remain authoritative because category pages can include unrelated roles. Afriwork's adapter follows the public jobs-page request using its anonymous role, applies the configured `sec` filters and current local-day publication range in the query, then fetches each matching job-detail page. GeezJobs' requested filtered route is disallowed by robots.txt, Hahu exposes no parseable listing links, and Palm Jobs returned HTTP 429 to a compliant request; these sources remain disabled rather than bypassing site restrictions. LinkedIn remains disabled because its requested route is disallowed by robots.txt. Apply the source definitions with `npm run sync:sources`; definitions absent from the file and manually added admin sources are preserved.

For the enabled job boards, detail fetching follows explicit cross-site source links and cross-site canonical job URLs for up to three hops. It only accepts another job-listing URL when the title still matches, respects the destination site's robots policy, and uses the deepest verified listing as the public source link; the source that discovered it remains recorded internally. Each external hop is limited to one 12-second request attempt. Set `resolve_original_source` to `false` on a source to disable this behavior.

The weighted classifier reads editable keywords from the Supabase `settings` row `classification_keywords`; source-specific `classification_threshold` can override its threshold. Extractor plugins validate completeness before routing. Jobs, internships, scholarships, hackathons, events, and open-source programs each use a category renderer.

Use authenticated `POST /api/sources/:id/test` to fetch up to five listings and preview deterministic job extraction. Results include the listed and resolved URLs, whether the page title was observed, recursive source-resolution decisions, safe application-link candidates, and specific rejection codes. Contact details and URL query strings are omitted. A `no_candidate` resolution means no link matched the resolver rules; it does not prove the board is the original publisher. Recursive hops require an observed matching title; an inherited feed title is not sufficient. This path does not create opportunities, update seen state, call AI, or send Telegram posts. Check a source preview before enabling it.

## Telegram publishing

Telegram is optional for collection. To publish, set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHANNEL_ID`, and `POSTING_ENABLED=true`. Add the bot as a channel admin with permission to post. Start with a private test channel and a low `MAX_POSTS_PER_RUN`. This cap counts new opportunities per collection run. Each opportunity is enqueued for every matching channel, so delivery rows can be higher than the cap; the publisher still processes at most one delivery per scheduler tick. The saved admin setting is restored after restart. Use `npm run check-channel` for a read-only permission check.

Set `TELEGRAM_DM_ENABLED=true` and `TELEGRAM_DM_CHAT_ID` only if private copies are wanted. `TELEGRAM_DM_CHAT_ID` must be the numeric ID of a private chat with the bot.

Scraped job descriptions are pre-cleaned by removing HTML tags/entities, normalizing vertical spacing, and separating jammed numbered blocks. The structured AI fallback returns validated JSON fields for `jobOverview`, `responsibilities`, and `requirements`. Gemini, explicitly enabled Groq, and OpenRouter free variants are tried sequentially with a seven-second timeout per request; the calls share existing per-run and daily AI request caps. If all providers fail or are disabled, the local substring-based parser builds safe fields from the description.

The current OpenRouter free cascade uses `nvidia/nemotron-3-ultra-550b-a55b:free`, `baidu/ernie-5.5-flash-preview:free`, and `google/gemma-4-31b-it:free` in that order. The previously requested Qwen 2.5 72B and Meta Llama 3 8B free IDs are not in the current free-model catalog. Groq must be explicitly opted in with `GROQ_ENABLED=true`, `GROQ_API_KEY`, and a currently supported `GROQ_MODEL`; `llama-3.3-70b-specdec` is not in Groq's current supported-model catalog. Gemini uses the configured `GEMINI_MODEL`; use a currently supported model rather than the retired `gemini-1.5-flash`.

The structured fields feed the canonical BikatTech renderer, retaining the field order, email instructions, `Apply 👉Here` link, follow footer, generated title hashtags, and `View Details` / `Apply Here` buttons. Posts still go through the database-backed publish queue and grammY delivery worker, which provides idempotency, rate limits, retries, HTML parsing, and link previews. Do not send a second direct Telegram message from the scraper. `DRY_RUN=true` disables persistence and Telegram delivery for a local preview.

Accepted opportunities are written to `publish_queue` for enabled channels whose `categories` include the classified category. The worker claims one due row per minute with a database lock. It enforces the global and per-channel limits, spaces multipart sends, records Telegram message IDs, retries ordinary failures at 1m/5m/30m/2h, and alerts when attempts are exhausted. A possibly accepted Telegram send is marked `needs_review` and is not retried.

Job posts use the BikatTech layout: emoji title and labeled company/location/type/qualification/experience/vacancies/deadline fields, then Job Overview, Key Responsibilities, Requirements, and How to Apply. Email applications include the CV/cover-letter/credentials instruction and a title-based subject; other applications use `Apply 👉Here`. Posts end with the BikatTech follow line and relevant hashtags. The final message has `View Details` and `Apply Here` buttons; when no separate application URL is available, both use the original listing URL.

## Operations

```powershell
npm test
npm run migrate
npm run run-automation
```

`npm run run-automation` runs one bounded tick; with `DRY_RUN=true` it performs a no-persistence preview. Set `MAX_SOURCES_PER_TICK` to cap the number of due sources processed in one tick. The source interval is jittered slightly after each run to spread requests over time.

The scheduler alerts the configured owner chat when a source changes to degraded/down or recovers. Set the `owner_alert_chat_id` setting in Supabase, or configure `TELEGRAM_DM_CHAT_ID`. The scheduler also records a heartbeat and alerts at most once per day if no Telegram posts have been recorded for 24 hours after its first day of operation.

On each tick, the database retention function deletes job-related records older than seven days and trims `opportunities`, catalog `jobs`, `seen_listings`, `publish_logs`, `runs`, and `run_events` to at most 100 newest eligible rows per table. Pruning an opportunity cascades to its queued delivery. Active publishing opportunities, unresolved channel posts, and pending direct messages are retained until resolved; expired delivery claims are removed. Source configuration, settings, channels, and administrator records are not pruned.

Never commit `.env`, Supabase credentials, AI keys, bot tokens, or private chat IDs. GitHub Actions tick logs should contain only the endpoint response, not secrets.
