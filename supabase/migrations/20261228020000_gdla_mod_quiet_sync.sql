-- GDLA Quiet Sync: short-lived, single-use claims for approved background clients.
-- No archive owner credential or Supabase service key is exposed to clients.

begin;

create table if not exists public.gdla_mod_claims (
  id uuid primary key default gen_random_uuid(),
  level_id text not null references public.levels(level_id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'claimed'
    check (status in ('claimed', 'imported', 'released', 'expired')),
  created_at bigint not null,
  expires_at bigint not null,
  completed_at bigint
);

create unique index if not exists gdla_mod_claims_one_active_level_idx
  on public.gdla_mod_claims(level_id) where status = 'claimed';
create index if not exists gdla_mod_claims_expiry_idx
  on public.gdla_mod_claims(status, expires_at);

alter table public.gdla_mod_claims enable row level security;
revoke all on public.gdla_mod_claims from public, anon, authenticated;
grant all on public.gdla_mod_claims to service_role;

create or replace function public.gdla_claim_missing_level(
  p_token_hash text, p_now bigint, p_expires_at bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  candidate public.levels%rowtype;
  claim_uuid uuid;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid claim token digest.';
  end if;
  if p_now is null or p_expires_at is null
     or p_expires_at <= p_now
     or p_expires_at > p_now + 10 * 60 * 1000 then
    raise exception 'Invalid claim expiry.';
  end if;

  update public.gdla_mod_claims
  set status = 'expired', completed_at = p_now
  where status = 'claimed' and expires_at <= p_now;

  delete from public.gdla_mod_claims
  where status <> 'claimed'
    and created_at < p_now - 30 * 24 * 60 * 60 * 1000;

  select l.*
  into candidate
  from public.levels l
  where l.status = 'pending'
    and l.level_data is null
    and (l.last_checked_at is null
      or l.last_checked_at < p_now - 6 * 60 * 60 * 1000)
    and not exists (
      select 1 from public.gdla_mod_claims c
      where c.level_id = l.level_id
        and c.status = 'claimed'
        and c.expires_at > p_now
    )
  order by l.submitted_at asc nulls first, l.level_id asc
  limit 1
  for update of l skip locked;

  if not found then
    return null;
  end if;

  insert into public.gdla_mod_claims(level_id, token_hash, status, created_at, expires_at)
  values (candidate.level_id, p_token_hash, 'claimed', p_now, p_expires_at)
  returning id into claim_uuid;

  return jsonb_build_object(
    'claimId', claim_uuid::text,
    'levelId', candidate.level_id,
    'title', coalesce(candidate.title, ''),
    'expiresAt', p_expires_at
  );
end;
$function$;

create or replace function public.gdla_release_mod_claim(
  p_claim_id uuid, p_token_hash text, p_now bigint, p_outcome text, p_detail text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  claim_row public.gdla_mod_claims%rowtype;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_outcome not in ('defer', 'unavailable') then
    return false;
  end if;

  select * into claim_row
  from public.gdla_mod_claims
  where id = p_claim_id
    and token_hash = p_token_hash
    and status = 'claimed'
    and expires_at > p_now
  for update;

  if not found then
    return false;
  end if;

  if p_outcome = 'unavailable' then
    update public.levels
    set
      last_checked_at = p_now,
      last_error = 'GDLA Quiet Sync: ' ||
        left(coalesce(p_detail, 'Playable data temporarily unavailable.'), 300)
    where level_id = claim_row.level_id
      and status = 'pending'
      and level_data is null;
  end if;

  update public.gdla_mod_claims
  set status = 'released', completed_at = p_now
  where id = claim_row.id;

  return true;
end;
$function$;

create or replace function public.gdla_import_mod_claimed_level(
  p_claim_id uuid,
  p_token_hash text,
  p_level_id text,
  p_level_data text,
  p_metadata jsonb,
  p_now bigint
)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  claim_row public.gdla_mod_claims%rowtype;
  changed_rows integer;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  if p_level_id is null or p_level_id !~ '^[0-9]{1,12}$' then
    raise exception 'Invalid Geometry Dash level ID.';
  end if;
  if p_level_data is null
     or octet_length(p_level_data) < 20
     or octet_length(p_level_data) > 33554432 then
    raise exception 'Playable level payload must be between 20 bytes and 32 MiB.';
  end if;

  select * into claim_row
  from public.gdla_mod_claims
  where id = p_claim_id
    and token_hash = p_token_hash
    and level_id = p_level_id
    and status = 'claimed'
    and expires_at > p_now
  for update;

  if not found then
    return false;
  end if;

  update public.levels
  set
    level_data = p_level_data,
    metadata_json = coalesce(metadata_json, '{}'::jsonb) || coalesce(p_metadata, '{}'::jsonb),
    last_checked_at = null,
    last_error = null
  where level_id = p_level_id
    and status = 'pending'
    and level_data is null;

  get diagnostics changed_rows = row_count;

  if changed_rows <> 1 then
    update public.gdla_mod_claims
    set status = 'released', completed_at = p_now
    where id = claim_row.id;
    return false;
  end if;

  update public.gdla_mod_claims
  set status = 'imported', completed_at = p_now
  where id = claim_row.id;

  return true;
end;
$function$;

revoke all on function public.gdla_claim_missing_level(text, bigint, bigint) from public, anon, authenticated;
revoke all on function public.gdla_release_mod_claim(uuid, text, bigint, text, text) from public, anon, authenticated;
revoke all on function public.gdla_import_mod_claimed_level(uuid, text, text, text, jsonb, bigint) from public, anon, authenticated;

grant execute on function public.gdla_claim_missing_level(text, bigint, bigint) to service_role;
grant execute on function public.gdla_release_mod_claim(uuid, text, bigint, text, text) to service_role;
grant execute on function public.gdla_import_mod_claimed_level(uuid, text, text, text, jsonb, bigint) to service_role;

notify pgrst, 'reload schema';

commit;
