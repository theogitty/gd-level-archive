-- Preserve GDLA Quiet Sync import statistics after queue rows are purged.
begin;

create table if not exists public.gdla_mod_imports (
  level_id text primary key check (level_id ~ '^[0-9]{1,12}$'),
  imported_at bigint not null check (imported_at > 0),
  level_data_sha256 text not null check (level_data_sha256 ~ '^[0-9a-f]{64}$')
);

create index if not exists gdla_mod_imports_imported_at_idx
  on public.gdla_mod_imports(imported_at desc);

alter table public.gdla_mod_imports enable row level security;
revoke all on public.gdla_mod_imports from public, anon, authenticated;
grant all on public.gdla_mod_imports to service_role;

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
  data_hash text;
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

  if p_metadata->'dataAcquisition'->>'client' = 'GDLA Quiet Sync' then
    data_hash := lower(coalesce(p_metadata->'dataAcquisition'->>'levelDataSha256', ''));
    if data_hash !~ '^[0-9a-f]{64}$' then
      raise exception 'GDLA Quiet Sync import is missing its verified level-data SHA-256 digest.';
    end if;

    insert into public.gdla_mod_imports(level_id, imported_at, level_data_sha256)
    values (p_level_id, p_now, data_hash)
    on conflict (level_id) do update
      set imported_at = excluded.imported_at,
          level_data_sha256 = excluded.level_data_sha256;
  end if;

  update public.gdla_mod_claims
  set status = 'imported', completed_at = p_now
  where id = claim_row.id;

  return true;
end;
$function$;

revoke all on function public.gdla_import_mod_claimed_level(uuid, text, text, text, jsonb, bigint)
  from public, anon, authenticated;
grant execute on function public.gdla_import_mod_claimed_level(uuid, text, text, text, jsonb, bigint)
  to service_role;

notify pgrst, 'reload schema';
commit;
