create index if not exists seen_listings_retention_idx
  on public.seen_listings (updated_at desc, key desc)
  where dm_pending = false and status <> 'channel-posting';
create index if not exists publish_logs_retention_idx
  on public.publish_logs (at desc, id desc);
create index if not exists runs_retention_idx
  on public.runs (started_at desc, id desc);
create index if not exists run_events_retention_idx
  on public.run_events (at desc, id desc);
create index if not exists delivery_claims_expiry_idx
  on public.delivery_claims (expires_at);

create or replace function public.prune_job_data(
  p_now timestamptz default now(),
  p_retention interval default interval '7 days',
  p_max_rows integer default 100
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_deleted integer := 0;
  v_table_deleted integer := 0;
begin
  if p_now is null or p_retention is null or p_retention <= interval '0' then
    raise exception 'p_now and a positive p_retention are required';
  end if;
  if p_max_rows is null or p_max_rows < 1 then
    raise exception 'p_max_rows must be a positive integer';
  end if;

  with ranked as (
    select id, first_seen_at,
      row_number() over (order by first_seen_at desc, id desc) as recency_rank
    from public.opportunities
    where status <> 'publishing'
  )
  delete from public.opportunities as opportunity
  using ranked
  where opportunity.id = ranked.id
    and (ranked.first_seen_at < p_now - p_retention or ranked.recency_rank > p_max_rows);
  get diagnostics v_deleted = row_count;

  with ranked as (
    select id, first_seen_at,
      row_number() over (order by first_seen_at desc, id desc) as recency_rank
    from public.jobs
  )
  delete from public.jobs as job
  using ranked
  where job.id = ranked.id
    and (ranked.first_seen_at < p_now - p_retention or ranked.recency_rank > p_max_rows);
  get diagnostics v_table_deleted = row_count;
  v_deleted := v_deleted + v_table_deleted;

  with ranked as (
    select key, updated_at,
      row_number() over (order by updated_at desc, key desc) as recency_rank
    from public.seen_listings
    where dm_pending = false and status <> 'channel-posting'
  )
  delete from public.seen_listings as seen
  using ranked
  where seen.key = ranked.key
    and (ranked.updated_at < p_now - p_retention or ranked.recency_rank > p_max_rows);
  get diagnostics v_table_deleted = row_count;
  v_deleted := v_deleted + v_table_deleted;

  with ranked as (
    select id, at,
      row_number() over (order by at desc, id desc) as recency_rank
    from public.publish_logs
  )
  delete from public.publish_logs as publish_log
  using ranked
  where publish_log.id = ranked.id
    and (ranked.at < p_now - p_retention or ranked.recency_rank > p_max_rows);
  get diagnostics v_table_deleted = row_count;
  v_deleted := v_deleted + v_table_deleted;

  with ranked as (
    select id, at,
      row_number() over (order by at desc, id desc) as recency_rank
    from public.run_events
  )
  delete from public.run_events as run_event
  using ranked
  where run_event.id = ranked.id
    and (ranked.at < p_now - p_retention or ranked.recency_rank > p_max_rows);
  get diagnostics v_table_deleted = row_count;
  v_deleted := v_deleted + v_table_deleted;

  with ranked as (
    select id, started_at,
      row_number() over (order by started_at desc, id desc) as recency_rank
    from public.runs
  )
  delete from public.runs as run
  using ranked
  where run.id = ranked.id
    and (ranked.started_at < p_now - p_retention or ranked.recency_rank > p_max_rows);
  get diagnostics v_table_deleted = row_count;
  v_deleted := v_deleted + v_table_deleted;

  delete from public.delivery_claims where expires_at < p_now;
  get diagnostics v_table_deleted = row_count;
  v_deleted := v_deleted + v_table_deleted;

  return v_deleted;
end;
$$;

revoke all on function public.prune_job_data(timestamptz, interval, integer) from public, anon, authenticated;
grant execute on function public.prune_job_data(timestamptz, interval, integer) to service_role;

notify pgrst, 'reload schema';
