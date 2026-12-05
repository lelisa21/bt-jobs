alter table public.runs
  add column if not exists queued integer not null default 0;
alter table public.runs
  add column if not exists queued_posts integer not null default 0;

notify pgrst, 'reload schema';
