import { pathToFileURL } from 'node:url';
import crypto from 'crypto';
import { Client } from 'pg';

const SOURCE_NAME = 'ethiotechjobs';
const SOURCE_URL_PATTERN = '^https?://(www\\.)?ethiotechjobs\\.com(/|$)';

function parseArgs(args) {
  const allowed = new Set(['--apply', `--confirm=${SOURCE_NAME}`]);
  const unknown = args.filter((arg) => !allowed.has(arg));
  if (unknown.length) {
    throw new Error(
      `Usage: npm run purge:ethiotechjobs -- [--apply --confirm=${SOURCE_NAME}]`
    );
  }
  const apply = args.includes('--apply');
  const confirmed = args.includes(`--confirm=${SOURCE_NAME}`);
  if (apply !== confirmed) {
    throw new Error(
      `Applying the purge requires both --apply and --confirm=${SOURCE_NAME}.`
    );
  }
  return { apply };
}

function getDatabaseUrl() {
  const value = String(process.env.SUPABASE_DB_URL || '').trim();
  if (!value) {
    throw new Error('SUPABASE_DB_URL must be set in the process environment.');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('SUPABASE_DB_URL must be a valid PostgreSQL connection URI.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.username || !url.password || !url.hostname ||
      !['require', 'verify-ca', 'verify-full'].includes(url.searchParams.get('sslmode'))) {
    throw new Error('SUPABASE_DB_URL must be a complete TLS PostgreSQL URI.');
  }
  return value;
}

function isEthioTechSource(source) {
  if (String(source && source.name || '').toLowerCase() === SOURCE_NAME) return true;
  try {
    return new URL(source && source.url).hostname.toLowerCase().replace(/^www\./, '') ===
      'ethiotechjobs.com';
  } catch {
    return false;
  }
}

function remainingCatalogSources(sources) {
  return (Array.isArray(sources) ? sources : []).filter(
    (source) => !isEthioTechSource(source)
  );
}

function opportunitySeenKeys(opportunities) {
  const keys = new Set();
  for (const opportunity of opportunities) {
    const url = opportunity.canonical_url || opportunity.source_url;
    if (url) {
      const digest = crypto.createHash('sha1').update(url).digest('hex').slice(0, 16);
      keys.add(`u:${digest}`);
    }
    if (opportunity.dedupe_key) {
      keys.add(`c:${opportunity.category}:${opportunity.dedupe_key}`);
      keys.add(`c:${opportunity.dedupe_key}`);
    }
  }
  return [...keys];
}

async function runPurge(client, { apply }) {
  await client.query('begin');
  try {
    const sourceResult = await client.query(
      'select id, enabled from public.sources where lower(name) = $1 for update',
      [SOURCE_NAME]
    );
    const source = sourceResult.rows[0];
    if (!source) throw new Error(`Source "${SOURCE_NAME}" was not found.`);

    const opportunityResult = await client.query(
      `select id, source_url, canonical_url, dedupe_key, category, status, data
       from public.opportunities
       where source_id = $1
          or lower(coalesce(data->>'source', '')) = $2
          or lower(coalesce(data->>'ingested_from', '')) = $2
          or source_url ~* $3
          or canonical_url ~* $3
       for update`,
      [source.id, SOURCE_NAME, SOURCE_URL_PATTERN]
    );
    const opportunities = opportunityResult.rows;
    const opportunityIds = opportunities.map((row) => row.id);
    const opportunityUrls = opportunities.flatMap((row) =>
      [row.source_url, row.canonical_url].filter(Boolean)
    );

    const runResult = await client.query(
      'select id, status from public.runs where source_id = $1 for update',
      [source.id]
    );
    const runIds = runResult.rows.map((row) => row.id);
    if (runResult.rows.some((row) => row.status === 'running')) {
      throw new Error('An EthioTechJobs run is active. Retry after it finishes.');
    }

    const catalogResult = await client.query(
      `select id, sources from public.jobs
       where exists (
         select 1
         from jsonb_array_elements(
           case when jsonb_typeof(sources) = 'array' then sources else '[]'::jsonb end
         ) as source_ref(item)
         where lower(coalesce(source_ref.item->>'name', '')) = $1
            or coalesce(source_ref.item->>'url', '') ~* $2
       )
       for update`,
      [SOURCE_NAME, SOURCE_URL_PATTERN]
    );
    const catalogChanges = catalogResult.rows.map((row) => ({
      id: row.id,
      remaining: remainingCatalogSources(row.sources),
    }));
    const catalogUrls = catalogResult.rows.flatMap((row) =>
      (Array.isArray(row.sources) ? row.sources : [])
        .filter(isEthioTechSource)
        .map((source) => source.url)
        .filter(Boolean)
    );
    const sourceUrls = [...new Set([...opportunityUrls, ...catalogUrls])];
    const seenKeys = opportunitySeenKeys(opportunities);

    const seenResult = await client.query(
      `select key, status, dm_pending
       from public.seen_listings
       where source_url ~* $1
          or source_url = any($2::text[])
          or key = any($3::text[])
          or lower(coalesce(metadata->>'source', '')) = $4
          or lower(coalesce(metadata->>'source_name', '')) = $4
          or lower(coalesce(metadata->>'ingested_from', '')) = $4
       for update`,
      [SOURCE_URL_PATTERN, sourceUrls, seenKeys, SOURCE_NAME]
    );
    if (seenResult.rows.some((row) => row.status === 'channel-posting' || row.dm_pending)) {
      throw new Error('An EthioTechJobs channel post or direct message is unresolved.');
    }

    const queueResult = opportunityIds.length
      ? await client.query(
          'select id, status from public.publish_queue where opportunity_id = any($1::uuid[]) for update',
          [opportunityIds]
        )
      : { rows: [] };
    if (queueResult.rows.some((row) => row.status === 'publishing') ||
        opportunities.some((row) => ['publishing', 'needs_review'].includes(row.status))) {
      throw new Error('An EthioTechJobs delivery is in flight or needs review.');
    }

    const eventResult = await client.query(
      `select id from public.run_events
       where source_id = $1
          or run_id = any($2::uuid[])
          or opportunity_id = any($3::uuid[])`,
      [source.id, runIds, opportunityIds]
    );
    const logResult = await client.query(
      `select id from public.publish_logs
       where source_url ~* $1 or source_url = any($2::text[])`,
      [SOURCE_URL_PATTERN, sourceUrls]
    );
    const claimResult = seenKeys.length
      ? await client.query(
          'select key from public.delivery_claims where key = any($1::text[])',
          [seenKeys]
        )
      : { rows: [] };

    const plan = {
      opportunities: opportunities.length,
      queuedDeliveries: queueResult.rows.length,
      seenListings: seenResult.rows.length,
      catalogJobsToDelete: catalogChanges.filter((row) => row.remaining.length === 0).length,
      catalogJobsToUpdate: catalogChanges.filter((row) => row.remaining.length > 0).length,
      publishLogs: logResult.rows.length,
      runs: runIds.length,
      runEvents: eventResult.rows.length,
      deliveryClaims: claimResult.rows.length,
    };

    if (apply) {
      await client.query(
        'update public.sources set enabled = false where id = $1',
        [source.id]
      );
      await client.query(
        `delete from public.run_events
         where source_id = $1
            or run_id = any($2::uuid[])
            or opportunity_id = any($3::uuid[])`,
        [source.id, runIds, opportunityIds]
      );
      await client.query('delete from public.runs where id = any($1::uuid[])', [runIds]);
      await client.query(
        'delete from public.publish_logs where source_url ~* $1 or source_url = any($2::text[])',
        [SOURCE_URL_PATTERN, sourceUrls]
      );
      if (seenKeys.length) {
        await client.query(
          'delete from public.delivery_claims where key = any($1::text[])',
          [seenKeys]
        );
      }
      await client.query(
        `delete from public.seen_listings
         where source_url ~* $1
            or source_url = any($2::text[])
            or key = any($3::text[])
            or lower(coalesce(metadata->>'source', '')) = $4
            or lower(coalesce(metadata->>'source_name', '')) = $4
            or lower(coalesce(metadata->>'ingested_from', '')) = $4`,
        [SOURCE_URL_PATTERN, sourceUrls, seenKeys, SOURCE_NAME]
      );
      if (opportunityIds.length) {
        await client.query(
          'delete from public.opportunities where id = any($1::uuid[])',
          [opportunityIds]
        );
      }
      for (const row of catalogChanges) {
        if (row.remaining.length) {
          await client.query(
            'update public.jobs set sources = $2::jsonb, updated_at = now() where id = $1',
            [row.id, JSON.stringify(row.remaining)]
          );
        } else {
          await client.query('delete from public.jobs where id = $1', [row.id]);
        }
      }
      await client.query('commit');
    } else {
      await client.query('rollback');
    }
    return { sourceEnabled: apply ? false : source.enabled, plan, applied: apply };
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  }
}

async function acquirePurgeLocks(client) {
  const owner = `ethiotechjobs-purge:${crypto.randomUUID()}`;
  const scheduler = await client.query(
    'select public.acquire_named_automation_lock($1, $2, $3) as acquired',
    ['scheduler-tick', owner, 1800]
  );
  if (scheduler.rows[0]?.acquired !== true) {
    throw new Error('The scheduler is active. Retry after its current tick finishes.');
  }
  try {
    const automation = await client.query(
      'select public.acquire_automation_lock($1, $2) as acquired',
      [owner, 1800]
    );
    if (automation.rows[0]?.acquired !== true) {
      throw new Error('An automation run is active. Retry after it finishes.');
    }
    return owner;
  } catch (error) {
    await client.query(
      'select public.release_named_automation_lock($1, $2)',
      ['scheduler-tick', owner]
    ).catch((releaseError) => {
      throw new Error(`${error.message} Releasing the scheduler lock also failed: ${releaseError.message}`, {
        cause: error,
      });
    });
    throw error;
  }
}

async function releasePurgeLocks(client, owner) {
  const results = await Promise.allSettled([
    client.query('select public.release_automation_lock($1)', [owner]),
    client.query(
      'select public.release_named_automation_lock($1, $2)',
      ['scheduler-tick', owner]
    ),
  ]);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const client = new Client({
    connectionString: getDatabaseUrl(),
    connectionTimeoutMillis: 15000,
    application_name: 'bikattech-purge-ethiotechjobs',
  });
  let lockOwner = null;
  try {
    await client.connect();
    if (options.apply) lockOwner = await acquirePurgeLocks(client);
    const result = await runPurge(client, options);
    console.log(JSON.stringify(result, null, 2));
    console.log(result.applied
      ? 'Database records purged. Existing Telegram channel messages are unchanged.'
      : `No rows changed. Re-run with --apply --confirm=${SOURCE_NAME} to apply.`);
  } finally {
    try {
      if (lockOwner) await releasePurgeLocks(client, lockOwner);
    } finally {
      await client.end();
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`EthioTechJobs purge failed: ${error.message}`);
    process.exitCode = 1;
  });
}

export default { parseArgs, isEthioTechSource, remainingCatalogSources, opportunitySeenKeys };
