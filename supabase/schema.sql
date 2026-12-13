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

-- Scope a longer timeout to the one large playable-level write operation.
-- This function is invoked only by server-side service_role code after the
-- archive API has validated the server response and integrity hash.
create or replace function public.gdla_import_verified_level(
  p_level_id text,
  p_level_data text,
  p_metadata jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = public
set statement_timeout = '60s'
as $function$
declare
  changed_rows integer;
begin
  if p_level_id is null or p_level_id !~ '^[0-9]{1,12}$' then
    raise exception 'Invalid Geometry Dash level ID.';
  end if;

  if p_level_data is null
     or octet_length(p_level_data) < 20
     or octet_length(p_level_data) > 33554432 then
    raise exception 'Playable level payload must be between 20 bytes and 32 MiB.';
  end if;

  update public.levels
  set
    level_data = p_level_data,
    metadata_json = coalesce(metadata_json, '{}'::jsonb) || coalesce(p_metadata, '{}'::jsonb),
    last_checked_at = null,
    last_error = null
  where
    level_id = p_level_id
    and status = 'pending'
    and level_data is null;

  get diagnostics changed_rows = row_count;
  return changed_rows = 1;
end;
$function$;

revoke all on function public.gdla_import_verified_level(text, text, jsonb) from public;
revoke all on function public.gdla_import_verified_level(text, text, jsonb) from anon;
revoke all on function public.gdla_import_verified_level(text, text, jsonb) from authenticated;
grant execute on function public.gdla_import_verified_level(text, text, jsonb) to service_role;

