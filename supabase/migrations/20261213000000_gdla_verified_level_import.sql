-- Give only the canonical playable-level write a longer execution window.
-- PostgREST calls remain at their normal role timeout for all other operations.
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

notify pgrst, 'reload schema';
