-- PostgreSQL schema for the GD Level Archive migration.
-- Timestamps retain the source D1 representation (Unix milliseconds).

create table if not exists public.levels (
  level_id text primary key,
  source_url text not null,
  status text not null default 'pending',
  title text,
  likes integer,
  submitted_at bigint not null,
  last_checked_at bigint,
  archive_identifier text,
  archive_url text,
  archived_at bigint,
  last_error text,
  level_data text,
  metadata_json jsonb
);

create index if not exists levels_pending_rank_idx
  on public.levels (likes desc nulls last, submitted_at asc)
  where status = 'pending';

create index if not exists levels_status_submitted_idx
  on public.levels (status, submitted_at);

create table if not exists public.hourly_runs (
  hour_slot bigint primary key,
  started_at bigint not null,
  finished_at bigint,
  outcome text not null
);

create table if not exists public.rate_limits (
  ip_hash text primary key,
  window_start bigint not null,
  request_count integer not null
);

-- Do not enable public writes. The replacement API should use a server-side
-- Supabase service-role key and validate/rate-limit submissions itself.
alter table public.levels enable row level security;
alter table public.hourly_runs enable row level security;
alter table public.rate_limits enable row level security;
