create or replace function public.claim_opportunity_for_publish(p_opportunity jsonb)
returns table(claimed boolean, opportunity_id uuid)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_canonical_url text := p_opportunity->>'canonical_url';
  v_dedupe_key text := p_opportunity->>'dedupe_key';
  v_category text := coalesce(p_opportunity->>'category', 'job');
  v_expiry_date date := nullif(coalesce(p_opportunity->>'deadline', p_opportunity->'data'->>'end_date_iso'), '')::date;
  v_existing_id uuid;
  v_id uuid;
begin
  if coalesce(v_canonical_url, '') = '' or coalesce(v_dedupe_key, '') = '' then
    raise exception 'canonical_url and dedupe_key are required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('url:' || v_canonical_url, 0));
  perform pg_advisory_xact_lock(hashtextextended('dedupe:' || v_dedupe_key, 0));

  select id into v_existing_id
  from public.opportunities
  where status in ('queued','publishing','published')
    and (
      (category = 'job' and first_seen_at >= now() - interval '60 days')
      or (category <> 'job' and coalesce(deadline, nullif(data->>'end_date_iso', '')::date) is distinct from null
          and coalesce(deadline, nullif(data->>'end_date_iso', '')::date) >= current_date)
      or (category <> 'job' and coalesce(deadline, nullif(data->>'end_date_iso', '')::date) is null)
    )
    and (canonical_url = v_canonical_url or dedupe_key = v_dedupe_key)
  order by first_seen_at desc
  limit 1;
  if v_existing_id is not null then
    return query select false, v_existing_id;
    return;
  end if;

  update public.opportunities
  set status = 'expired', updated_at = now()
  where status in ('queued','publishing','published')
    and (
      (category = 'job' and first_seen_at < now() - interval '60 days')
      or (category <> 'job' and coalesce(deadline, nullif(data->>'end_date_iso', '')::date) < current_date)
    )
    and (dedupe_key = v_dedupe_key or canonical_url = v_canonical_url);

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
        category = v_category,
        source_id = nullif(p_opportunity->>'source_id', '')::uuid,
        source_url = p_opportunity->>'source_url',
        content_hash = p_opportunity->>'content_hash',
        extraction_method = coalesce(p_opportunity->>'extraction_method', 'rules'),
        data = coalesce(p_opportunity->'data', '{}'::jsonb),
        apply = coalesce(p_opportunity->'apply', '{}'::jsonb),
        published_at_source = nullif(p_opportunity->>'published_at_source', '')::timestamptz,
        deadline = v_expiry_date,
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
    v_category,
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
    v_expiry_date,
    coalesce(nullif(p_opportunity->>'first_seen_at', '')::timestamptz, now()),
    now()
  ) returning id into v_id;

  return query select true, v_id;
end;
$$;
