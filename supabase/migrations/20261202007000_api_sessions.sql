create table if not exists public.admin_sessions (
  token_hash text primary key,
  admin_user_id uuid not null references public.admin_users(id) on delete cascade,
  csrf_token text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index if not exists admin_sessions_expiry_idx on public.admin_sessions (expires_at);

create table if not exists public.login_attempts (
  email text not null,
  ip_hash text not null,
  failures integer not null default 0,
  window_started_at timestamptz not null default now(),
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  primary key (email, ip_hash)
);

alter table public.admin_sessions enable row level security;
alter table public.login_attempts enable row level security;
grant all on public.admin_sessions, public.login_attempts to service_role;
