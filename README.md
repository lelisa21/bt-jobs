# BikatTech Jobs

A searchable catalog of Ethiopian technology opportunities with automated source collection and optional Telegram publishing. Supabase stores sources, opportunities, publish history, run events, and scheduler locks.

## Automation model

The backend owns scheduling. At startup it imports missing source definitions from `sources.json`, then checks for due sources every minute. Each source has its own database interval, health state, and lock. The GitHub Actions workflow in `.github/workflows/tick.yml` is only a backup trigger: it sends `POST /api/tick` with a bearer token and contains no scraping or publishing code.

`GET /health` is a cheap uptime check. `POST /api/sources/:id/test` runs a source preview without saving or publishing. Source repository operations are in `src/storage/source-store.js`.

## Setup

1. Install Node.js 20.18.1 or later and run `npm ci`.
2. Copy `.env.example` to `.env`, then set `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_DB_URL`, `ADMIN_PASSWORD`, and a long random `TICK_TOKEN`.
3. Apply database migrations and import existing records:

   ```powershell
   npm run migrate
   npm run migrate-opportunities
   ```

4. Start the backend with `npm start`. The first boot imports source definitions not already present in the database.
5. For the backup trigger, set the GitHub repository variable `RENDER_URL` and secret `TICK_TOKEN` to match the backend.

Telegram is optional. To enable publishing, configure `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHANNEL_ID`, and `POSTING_ENABLED=true`. Keep `POSTING_ENABLED=false` while verifying source previews. AI extraction is optional; without an AI key, the deterministic extractor remains available.

## Source configuration

`sources.json` is used only to seed missing database rows on first boot. Subsequent source schedules and health data live in Supabase. Source types are `html`, `rss`, `telegram`, `api`, and `sitemap`. Common options include `interval_minutes`, `max_items_per_run`, `freshness_hours`, `classification_threshold`, `linkSelector`, `linkPattern`, and `contentSelector`. API JSON path mappings and request headers belong in each source's `config` object.

Use the authenticated `POST /api/sources/:id/test` route to list a few items and preview deterministic extraction without writing records or sending Telegram messages.

Classification defaults are in `src/classify/classifier.js`. Edit the Supabase `settings` row with key `classification_keywords` to override `positive`, `negative`, per-category term lists, term `weight`, and `threshold`. Channels with an enabled category receive matching queue items. With `POSTING_ENABLED=true`, the configured environment channel is seeded on boot if no matching channel row exists; other channel routes are managed in the `channels` table.

Publishing runs from `publish_queue`, one due delivery per scheduler tick. The database claim enforces a global 20-message/minute cap and each channel's `max_posts_per_hour`; multipart sends are spaced at 3 seconds. Failures retry after 1 minute, 5 minutes, 30 minutes, then 2 hours, and the fifth failed attempt is marked failed. Ambiguous Telegram timeouts go to `needs_review` and are never resent automatically.

## Useful commands

```powershell
npm test
npm run build:site
npm run run-automation
```

`npm run run-automation` invokes one bounded scheduler tick; with `DRY_RUN=true` it runs a no-persistence preview. Never commit `.env`, database connection strings, API keys, or Telegram credentials.
