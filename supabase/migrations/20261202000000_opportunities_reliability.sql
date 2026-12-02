create table if not exists public.sources (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  type text not null check (type in ('html','rss','telegram','api','sitemap')),
  url text not null,
  enabled boolean not null default true,
  categories text[] not null default '{job}',
  channel_id uuid,
  interval_minutes integer not null default 60 check (interval_minutes > 0),
  max_items_per_run integer not null default 50 check (max_items_per_run > 0),
  freshness_hours integer not null default 72 check (freshness_hours > 0),
  config jsonb not null default '{}'::jsonb,
  respect_robots boolean not null default true,
  last_run_at timestamptz,
  last_success_at timestamptz,
  consecutive_failures integer not null default 0,
  last_error text,
  status text not null default 'unknown'
);

create table if not exists public.channels (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  telegram_chat_id text not null unique,
  handle text,
  categories text[] not null default '{}',
  enabled boolean not null default false,
  max_posts_per_hour integer not null default 6,
  quiet_hours jsonb,
  follow_footer text
);

create table if not exists public.opportunities (
  id uuid primary key default gen_random_uuid(),
  category text not null default 'job',
  source_id uuid references public.sources(id) on delete set null,
  source_url text not null,
  canonical_url text not null,
  dedupe_key text not null,
  content_hash text,
  status text not null default 'discovered',
  reject_reason text,
  reject_code text,
  relevance_score numeric,
  extraction_method text not null default 'rules',
  data jsonb not null default '{}'::jsonb,
  apply jsonb not null default '{}'::jsonb,
  rendered jsonb,
  published_at_source timestamptz,
  deadline date,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists opportunities_active_dedupe_idx
  on public.opportunities (dedupe_key)
  where status in ('queued','publishing','published');
create index if not exists opportunities_canonical_seen_idx
  on public.opportunities (canonical_url, first_seen_at desc);
create index if not exists opportunities_status_updated_idx
  on public.opportunities (status, updated_at desc);

create or replace function public.claim_opportunity_for_publish(p_opportunity jsonb)
returns table(claimed boolean, opportunity_id uuid)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_canonical_url text := p_opportunity->>'canonical_url';
  v_dedupe_key text := p_opportunity->>'dedupe_key';
  v_existing_id uuid;
  v_id uuid;
begin
  if coalesce(v_canonical_url, '') = '' or coalesce(v_dedupe_key, '') = '' then
    raise exception 'canonical_url and dedupe_key are required';
  end if;

  -- Serialize both URL identity and normalized job identity before checking the 60-day window.
  perform pg_advisory_xact_lock(hashtextextended('url:' || v_canonical_url, 0));
  perform pg_advisory_xact_lock(hashtextextended('dedupe:' || v_dedupe_key, 0));

  select id into v_existing_id
  from public.opportunities
  where status in ('queued','publishing','published')
    and first_seen_at >= now() - interval '60 days'
    and (canonical_url = v_canonical_url or dedupe_key = v_dedupe_key)
  order by first_seen_at desc
  limit 1;
  if v_existing_id is not null then
    return query select false, v_existing_id;
    return;
  end if;

  -- Release the partial unique key only after its published record leaves the window.
  update public.opportunities
  set status = 'expired', updated_at = now()
  where dedupe_key = v_dedupe_key
    and status in ('queued','published')
    and first_seen_at < now() - interval '60 days';

  select id into v_id
  from public.opportunities
  where canonical_url = v_canonical_url
    and dedupe_key = v_dedupe_key
    and status in ('discovered','extracted')
  order by first_seen_at desc
  limit 1
  for update;
  if v_id is not null then
    update public.opportunities
    set status = 'publishing',
        source_url = p_opportunity->>'source_url',
        content_hash = p_opportunity->>'content_hash',
        extraction_method = coalesce(p_opportunity->>'extraction_method', 'rules'),
        data = coalesce(p_opportunity->'data', '{}'::jsonb),
        apply = coalesce(p_opportunity->'apply', '{}'::jsonb),
        published_at_source = nullif(p_opportunity->>'published_at_source', '')::timestamptz,
        deadline = nullif(p_opportunity->>'deadline', '')::date,
        last_seen_at = now(),
        updated_at = now()
    where id = v_id;
    return query select true, v_id;
    return;
  end if;

  insert into public.opportunities (
    category, source_id, source_url, canonical_url, dedupe_key, content_hash, status,
    extraction_method, data, apply, published_at_source, deadline, first_seen_at, last_seen_at
  ) values (
    coalesce(p_opportunity->>'category', 'job'),
    nullif(p_opportunity->>'source_id', '')::uuid,
    p_opportunity->>'source_url',
    v_canonical_url,
    v_dedupe_key,
    p_opportunity->>'content_hash',
    'publishing',
    coalesce(p_opportunity->>'extraction_method', 'rules'),
    coalesce(p_opportunity->'data', '{}'::jsonb),
    coalesce(p_opportunity->'apply', '{}'::jsonb),
    nullif(p_opportunity->>'published_at_source', '')::timestamptz,
    nullif(p_opportunity->>'deadline', '')::date,
    coalesce(nullif(p_opportunity->>'first_seen_at', '')::timestamptz, now()),
    now()
  ) returning id into v_id;

  return query select true, v_id;
end;
$$;

create table if not exists public.publish_queue (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  channel_id uuid not null references public.channels(id) on delete cascade,
  status text not null default 'queued',
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  scheduled_for timestamptz,
  telegram_message_ids bigint[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (opportunity_id, channel_id)
);
create index if not exists publish_queue_due_idx
  on public.publish_queue (next_attempt_at) where status = 'queued';

create table if not exists public.runs (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references public.sources(id) on delete set null,
  trigger text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',
  listed integer not null default 0,
  fetched integer not null default 0,
  new integer not null default 0,
  rejected integer not null default 0,
  duplicates integer not null default 0,
  published integer not null default 0,
  errors integer not null default 0,
  details jsonb not null default '{}'::jsonb
);
create index if not exists runs_started_at_idx on public.runs (started_at desc);

create table if not exists public.run_events (
  id bigint generated by default as identity primary key,
  run_id uuid not null references public.runs(id) on delete cascade,
  at timestamptz not null default now(),
  level text not null default 'info',
  source_id uuid references public.sources(id) on delete set null,
  opportunity_id uuid references public.opportunities(id) on delete set null,
  code text,
  message text not null,
  data jsonb not null default '{}'::jsonb
);
create index if not exists run_events_run_at_idx on public.run_events (run_id, at);

create table if not exists public.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  role text not null default 'viewer' check (role in ('admin','viewer')),
  created_at timestamptz not null default now()
);

alter table public.sources enable row level security;
alter table public.channels enable row level security;
alter table public.opportunities enable row level security;
alter table public.publish_queue enable row level security;
alter table public.runs enable row level security;
alter table public.run_events enable row level security;
alter table public.settings enable row level security;
alter table public.admin_users enable row level security;

grant all on public.sources, public.channels, public.opportunities, public.publish_queue,
  public.runs, public.run_events, public.settings, public.admin_users to service_role;
grant usage, select on sequence public.run_events_id_seq to service_role;
revoke all on function public.claim_opportunity_for_publish(jsonb) from public, anon, authenticated;
grant execute on function public.claim_opportunity_for_publish(jsonb) to service_role;
