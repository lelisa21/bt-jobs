alter table public.publish_logs add column if not exists channel_id uuid references public.channels(id) on delete set null;
alter table public.publish_logs add column if not exists telegram_message_ids bigint[] not null default '{}';
alter table public.publish_logs add column if not exists dm_message_ids bigint[] not null default '{}';
alter table public.publish_queue add column if not exists claimed_at timestamptz;
alter table public.publish_queue add column if not exists updated_at timestamptz not null default now();
update public.seen_listings
set status = 'needs_review',
    metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('lastError', 'Legacy direct delivery was interrupted before the database queue was introduced.')
where status = 'channel-posting';
create index if not exists publish_queue_claim_idx on public.publish_queue (scheduled_for, next_attempt_at, created_at) where status = 'queued';

create or replace function public.claim_due_publish_queue()
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row record;
  v_queue jsonb;
  v_stale record;
begin
  for v_stale in
    update public.publish_queue
    set status = 'needs_review', last_error = 'Worker lease expired while delivery outcome was unknown.', updated_at = now()
    where status = 'publishing' and claimed_at < now() - interval '15 minutes'
    returning opportunity_id
  loop
    update public.opportunities set status = 'needs_review', updated_at = now() where id = v_stale.opportunity_id;
  end loop;

  select q.*, o.category, o.source_url, o.canonical_url, o.data, o.apply, o.rendered,
         c.telegram_chat_id, c.handle, c.max_posts_per_hour, c.follow_footer
  into v_row
  from public.publish_queue q
  join public.opportunities o on o.id = q.opportunity_id
  join public.channels c on c.id = q.channel_id
  where q.status = 'queued'
    and q.next_attempt_at <= now()
    and (q.scheduled_for is null or q.scheduled_for <= now())
    and c.enabled
    and (select coalesce(sum(greatest(cardinality(pl.telegram_message_ids), case when pl.channel_message_id is null then 0 else 1 end) + greatest(cardinality(pl.dm_message_ids), case when pl.dm_message_id is null then 0 else 1 end)), 0)
         from public.publish_logs pl where pl.at > now() - interval '1 minute') < 20
    and (select count(*) from public.publish_logs pl
         where pl.channel_id = c.id and pl.at > now() - interval '1 hour') < greatest(c.max_posts_per_hour, 1)
    and not exists (select 1 from public.publish_logs pl
                    where pl.channel_id = c.id and pl.at > now() - interval '1 second')
  order by coalesce(q.scheduled_for, q.next_attempt_at), q.created_at
  limit 1
  for update of q skip locked;

  if not found then return null; end if;

  update public.publish_queue as q
  set status = 'publishing', attempts = attempts + 1, claimed_at = now(), updated_at = now()
  where q.id = v_row.id
  returning to_jsonb(q) into v_queue;

  return v_queue || jsonb_build_object(
    'opportunity', jsonb_build_object(
      'id', v_row.opportunity_id, 'category', v_row.category, 'source_url', v_row.source_url,
      'canonical_url', v_row.canonical_url, 'data', v_row.data, 'apply', v_row.apply, 'rendered', v_row.rendered
    ),
    'channel', jsonb_build_object(
      'id', v_row.channel_id, 'telegram_chat_id', v_row.telegram_chat_id, 'handle', v_row.handle,
      'max_posts_per_hour', v_row.max_posts_per_hour, 'follow_footer', v_row.follow_footer
    )
  );
end;
$$;

revoke all on function public.claim_due_publish_queue() from public, anon, authenticated;
grant execute on function public.claim_due_publish_queue() to service_role;
