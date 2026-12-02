create or replace function public.claim_daily_ai_call(p_limit integer default 50)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_claimed boolean;
  v_day text := current_date::text;
  v_limit integer := greatest(coalesce(p_limit, 50), 1);
begin
  insert into public.settings (key, value)
  values ('ai_daily_budget', jsonb_build_object('day', v_day, 'count', 0))
  on conflict (key) do nothing;

  update public.settings
  set value = case
        when value->>'day' is distinct from v_day
          then jsonb_build_object('day', v_day, 'count', 1)
        else jsonb_set(value, '{count}', to_jsonb(coalesce((value->>'count')::integer, 0) + 1), true)
      end,
      updated_at = now()
  where key = 'ai_daily_budget'
    and (value->>'day' is distinct from v_day or coalesce((value->>'count')::integer, 0) < v_limit)
  returning true into v_claimed;

  return coalesce(v_claimed, false);
end;
$$;

revoke all on function public.claim_daily_ai_call(integer) from public, anon, authenticated;
grant execute on function public.claim_daily_ai_call(integer) to service_role;
