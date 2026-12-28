-- Durable public Geometry Dash profile snapshots and monotonic player-ID crawl state.
create table if not exists public.profiles (
  player_id text primary key check (player_id ~ '^[0-9]{1,12}$' and player_id <> '0'),
  account_id text,
  username text not null,
  status text not null default 'pending'
    check (status in ('pending', 'uploaded', 'failed')),
  source_url text not null,
  profile_json jsonb not null,
  icons_json jsonb not null default '[]'::jsonb,
  submitted_at bigint not null,
  last_checked_at bigint,
  archive_identifier text,
  archive_url text,
  archived_at bigint,
  profile_hash text,
  last_error text,
  updated_at bigint not null
);

create index if not exists profiles_status_queue_idx
  on public.profiles (status, submitted_at, player_id);
create index if not exists profiles_account_id_idx
  on public.profiles (account_id);
create index if not exists profiles_username_idx
  on public.profiles (username);

-- The cursor advances by player ID, not by recently discovered users or a random
-- sample. Every attempted ID is checkpointed only after it has been resolved or
-- confirmed absent, so transient upstream failures retry the same ID.
create table if not exists public.profile_crawl_state (
  id boolean primary key default true check (id = true),
  next_player_id bigint not null default 1 check (next_player_id between 1 and 1000000000000),
  checked_ids bigint not null default 0,
  profiles_found bigint not null default 0,
  profiles_missing bigint not null default 0,
  profiles_queued bigint not null default 0,
  profiles_archived bigint not null default 0,
  profiles_duplicate bigint not null default 0,
  last_player_id bigint,
  last_outcome text,
  updated_at bigint not null
);

insert into public.profile_crawl_state (id, next_player_id, updated_at)
values (true, 1, (extract(epoch from now()) * 1000)::bigint)
on conflict (id) do nothing;

alter table public.profiles enable row level security;
alter table public.profile_crawl_state enable row level security;
revoke all on table public.profiles from public, anon, authenticated;
revoke all on table public.profile_crawl_state from public, anon, authenticated;
grant all on table public.profiles to service_role;
grant all on table public.profile_crawl_state to service_role;

notify pgrst, 'reload schema';
