alter table public.sources add column if not exists next_run_at timestamptz;
update public.sources set next_run_at = now() where enabled and next_run_at is null;
create index if not exists sources_due_idx on public.sources (next_run_at) where enabled;

create or replace function public.acquire_named_automation_lock(
  p_name text,
  p_owner text,
  p_lease_seconds integer default 1800
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  acquired boolean := false;
begin
  if coalesce(p_name, '') = '' or coalesce(p_owner, '') = '' then
    raise exception 'p_name and p_owner are required';
  end if;
  if p_lease_seconds < 60 or p_lease_seconds > 3600 then
    raise exception 'p_lease_seconds must be between 60 and 3600';
  end if;

  insert into public.automation_locks (name, owner, locked_until)
  values (p_name, p_owner, now() + make_interval(secs => p_lease_seconds))
  on conflict (name) do update
    set owner = excluded.owner, locked_until = excluded.locked_until
    where public.automation_locks.locked_until < now()
       or public.automation_locks.owner = p_owner
  returning true into acquired;

  return coalesce(acquired, false);
end;
$$;

create or replace function public.release_named_automation_lock(p_name text, p_owner text)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.automation_locks
  set owner = null, locked_until = now()
  where name = p_name and owner = p_owner;
$$;

revoke all on function public.acquire_named_automation_lock(text,text,integer) from public, anon, authenticated;
revoke all on function public.release_named_automation_lock(text,text) from public, anon, authenticated;
grant execute on function public.acquire_named_automation_lock(text,text,integer) to service_role;
grant execute on function public.release_named_automation_lock(text,text) to service_role;
