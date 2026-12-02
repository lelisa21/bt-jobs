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

Supported adapters are `html`, `rss`, `telegram`, `api`, and `sitemap`. Each source can set `enabled`, `categories`, `interval_minutes`, `max_items_per_run`, `freshness_hours`, `respect_robots`, and adapter-specific config. API sources map nested JSON using `itemsPath`, `urlPath`, `titlePath`, `textPath`, `publishedAtPath`, and `applyUrlPath`. Sitemap sources can filter URL paths with `linkPattern`.

The weighted classifier reads editable keywords from the Supabase `settings` row `classification_keywords`; source-specific `classification_threshold` can override its threshold. Extractor plugins validate completeness before routing. Jobs, internships, scholarships, hackathons, events, and open-source programs each use a category renderer.

Use authenticated `POST /api/sources/:id/test` to fetch up to five listings and preview deterministic job extraction. This path does not create opportunities, update seen state, call AI, or send Telegram posts. Check a source preview before enabling it.

## Telegram publishing

Telegram is optional for collection. To publish, set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHANNEL_ID`, and `POSTING_ENABLED=true`. Add the bot as a channel admin with permission to post. Start with a private test channel and a low `MAX_POSTS_PER_RUN`. Use `npm run check-channel` for a read-only permission check.

Set `TELEGRAM_DM_ENABLED=true` and `TELEGRAM_DM_CHAT_ID` only if private copies are wanted. `TELEGRAM_DM_CHAT_ID` must be the numeric ID of a private chat with the bot.

`GEMINI_API_KEY` and `OPENROUTER_API_KEY` are optional. When no AI provider is configured, deterministic extraction continues to run. `DRY_RUN=true` disables persistence and Telegram delivery for a local preview.

Accepted opportunities are written to `publish_queue` for enabled channels whose `categories` include the classified category. The worker claims one due row per minute with a database lock. It enforces the global and per-channel limits, spaces multipart sends, records Telegram message IDs, retries ordinary failures at 1m/5m/30m/2h, and alerts when attempts are exhausted. A possibly accepted Telegram send is marked `needs_review` and is not retried.

## Operations

```powershell
npm test
npm run migrate
npm run run-automation
```

`npm run run-automation` runs one bounded tick; with `DRY_RUN=true` it performs a no-persistence preview. Set `MAX_SOURCES_PER_TICK` to cap the number of due sources processed in one tick. The source interval is jittered slightly after each run to spread requests over time.

The scheduler alerts the configured owner chat when a source changes to degraded/down or recovers. Set the `owner_alert_chat_id` setting in Supabase, or configure `TELEGRAM_DM_CHAT_ID`. The scheduler also records a heartbeat and alerts at most once per day if no Telegram posts have been recorded for 24 hours after its first day of operation.

Never commit `.env`, Supabase credentials, AI keys, bot tokens, or private chat IDs. GitHub Actions tick logs should contain only the endpoint response, not secrets.
