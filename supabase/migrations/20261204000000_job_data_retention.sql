create index if not exists opportunities_retention_idx
  on public.opportunities (first_seen_at desc, id desc);
create index if not exists jobs_retention_idx
  on public.jobs (first_seen_at desc, id desc);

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

  return v_deleted + v_table_deleted;
end;
$$;

revoke all on function public.prune_job_data(timestamptz, interval, integer) from public, anon, authenticated;
grant execute on function public.prune_job_data(timestamptz, interval, integer) to service_role;

notify pgrst, 'reload schema';
