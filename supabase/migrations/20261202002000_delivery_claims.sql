create table if not exists public.delivery_claims (
  key text primary key,
  owner text,
  expires_at timestamptz not null default now()
);
alter table public.delivery_claims enable row level security;
grant all on public.delivery_claims to service_role;

create or replace function public.claim_delivery(p_key text, p_owner text, p_lease_seconds integer default 600)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  acquired boolean := false;
begin
  if coalesce(p_key, '') = '' or coalesce(p_owner, '') = '' then
    raise exception 'p_key and p_owner are required';
  end if;
  if p_lease_seconds < 60 or p_lease_seconds > 1800 then
    raise exception 'p_lease_seconds must be between 60 and 1800';
  end if;

  insert into public.delivery_claims (key, owner, expires_at)
  values (p_key, p_owner, now() + make_interval(secs => p_lease_seconds))
  on conflict (key) do update
    set owner = excluded.owner, expires_at = excluded.expires_at
    where public.delivery_claims.expires_at < now()
       or public.delivery_claims.owner = p_owner
  returning true into acquired;

  return coalesce(acquired, false);
end;
$$;

create or replace function public.release_delivery(p_key text, p_owner text)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.delivery_claims
  set owner = null, expires_at = now()
  where key = p_key and owner = p_owner;
$$;

revoke all on function public.claim_delivery(text,text,integer) from public, anon, authenticated;
revoke all on function public.release_delivery(text,text) from public, anon, authenticated;
grant execute on function public.claim_delivery(text,text,integer) to service_role;
grant execute on function public.release_delivery(text,text) to service_role;
