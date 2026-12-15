import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Client } from 'pg';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = path.join(root, 'supabase', 'migrations');
const migrationTable = 'app_private.schema_migrations';

function getDatabaseUrl() {
  const value = String(process.env.SUPABASE_DB_URL || '').trim();
  if (!value) {
    throw new Error('SUPABASE_DB_URL is required. Use the PostgreSQL connection URI from Supabase Dashboard > Connect.');
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('SUPABASE_DB_URL must be a valid PostgreSQL connection URI.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('SUPABASE_DB_URL must use the postgres:// or postgresql:// scheme.');
  }
  if (!url.username || !url.password || !url.hostname) {
    throw new Error('SUPABASE_DB_URL must include the database host, username, and password.');
  }
  if (!['require', 'verify-ca', 'verify-full'].includes(url.searchParams.get('sslmode'))) {
    throw new Error('SUPABASE_DB_URL must require TLS; copy the full connection URI from Supabase Dashboard > Connect.');
  }
  return { value, url };
}

function listMigrations() {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migration directory not found: ${migrationsDir}`);
  }
  const migrations = fs.readdirSync(migrationsDir)
    .filter((name) => /^\d+_[a-z0-9_-]+\.sql$/i.test(name))
    .sort();
  if (!migrations.length) throw new Error('No numbered SQL migration files were found.');
  return migrations;
}

function checksum(contents) {
  return crypto.createHash('sha256').update(contents).digest('hex');
}

async function verifySchema(client) {
  const { rows } = await client.query(`
    select
      to_regclass('public.seen_listings') is not null as seen_listings,
      to_regclass('public.jobs') is not null as jobs,
      to_regclass('public.publish_logs') is not null as publish_logs,
      to_regclass('public.automation_locks') is not null as automation_locks,
      to_regclass('public.sources') is not null as sources,
      to_regclass('public.opportunities') is not null as opportunities,
      to_regclass('public.runs') is not null as runs,
      to_regclass('public.run_events') is not null as run_events,
      to_regclass('public.admin_sessions') is not null as admin_sessions,
      to_regclass('public.login_attempts') is not null as login_attempts,
      to_regprocedure('public.claim_opportunity_for_publish(jsonb)') is not null as claim_opportunity,
      to_regclass('public.delivery_claims') is not null as delivery_claims,
      to_regprocedure('public.claim_delivery(text,text,integer)') is not null as claim_delivery,
      to_regprocedure('public.release_delivery(text,text)') is not null as release_delivery,
      to_regprocedure('public.acquire_automation_lock(text,integer)') is not null as acquire_lock,
      to_regprocedure('public.release_automation_lock(text)') is not null as release_lock,
      to_regprocedure('public.acquire_named_automation_lock(text,text,integer)') is not null as acquire_named_lock,
      to_regprocedure('public.release_named_automation_lock(text,text)') is not null as release_named_lock,
      exists (select 1 from information_schema.columns where table_schema='public' and table_name='sources' and column_name='next_run_at') as source_next_run,
      to_regprocedure('public.claim_due_publish_queue()') is not null as claim_publish_queue,
      to_regprocedure('public.claim_daily_ai_call(integer)') is not null as claim_daily_ai_call,
      to_regprocedure('public.prune_job_data(timestamp with time zone,interval,integer)') is not null as prune_job_data,
      exists (select 1 from information_schema.columns where table_schema='public' and table_name='publish_logs' and column_name='channel_id') as publish_log_channel,
      exists (select 1 from information_schema.columns where table_schema='public' and table_name='publish_logs' and column_name='telegram_message_ids') as publish_log_message_ids,
      exists (select 1 from information_schema.columns where table_schema='public' and table_name='publish_logs' and column_name='dm_message_ids') as publish_log_dm_message_ids,
      exists (select 1 from information_schema.columns where table_schema='public' and table_name='runs' and column_name='queued') as runs_queued,
      exists (select 1 from information_schema.columns where table_schema='public' and table_name='runs' and column_name='queued_posts') as runs_queued_posts
  `);
  const missing = Object.entries(rows[0] || {})
    .filter(([, exists]) => !exists)
    .map(([name]) => name);
  if (missing.length) {
    throw new Error(`Schema verification failed; missing database objects: ${missing.join(', ')}`);
  }
}

async function migrate() {
  const { value: connectionString, url } = getDatabaseUrl();
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 15000,
    application_name: 'bikattech-jobs-migrate',
  });
  let connected = false;

  try {
    await client.connect();
    connected = true;
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(731950440117)');
    await client.query(`create schema if not exists app_private`);
    await client.query(`
      create table if not exists ${migrationTable} (
        name text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      )
    `);

    const appliedNames = [];
    for (const name of listMigrations()) {
      const file = path.join(migrationsDir, name);
      const contents = fs.readFileSync(file, 'utf8');
      const digest = checksum(contents);
      const existing = await client.query(
        `select checksum from ${migrationTable} where name = $1`,
        [name],
      );

      if (existing.rowCount) {
        if (existing.rows[0].checksum !== digest) {
          throw new Error(`Applied migration ${name} has changed; create a new migration instead.`);
        }
        continue;
      }

      console.log(`Applying ${name}`);
      await client.query(contents);
      await client.query(
        `insert into ${migrationTable} (name, checksum) values ($1, $2)`,
        [name, digest],
      );
      appliedNames.push(name);
    }

    await client.query('commit');
    await verifySchema(client);
    console.log(appliedNames.length
      ? `Migration complete. Applied ${appliedNames.length} migration(s).`
      : 'Migration complete. Database is already up to date.');
  } catch (error) {
    if (connected) await client.query('rollback').catch(() => {});
    if (error.code === 'ENETUNREACH' || error.code === 'ETIMEDOUT') {
      throw new Error(`Could not reach the Supabase database (${error.code}). Use the Session pooler URI from Supabase Dashboard > Connect if direct IPv6 is unavailable.`);
    }
    if (error.code === 'ENOTFOUND') {
      throw new Error('Could not resolve the database host in SUPABASE_DB_URL. Check the URI from Supabase Dashboard > Connect.');
    }
    throw error;
  } finally {
    if (connected) await client.end();
  }
}

migrate().catch((error) => {
  console.error(`Migration failed: ${error.message}`);
  process.exitCode = 1;
});
