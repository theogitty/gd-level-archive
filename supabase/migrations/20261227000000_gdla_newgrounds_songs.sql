-- Separate Newgrounds song catalogue and level-to-song links.
-- The Edge Function and uploader access these tables with the Supabase service role.
create table if not exists public.newgrounds_songs (
  song_id text primary key check (song_id ~ '^[0-9]{1,12}$' and song_id <> '0'),
  status text not null default 'pending'
    check (status in ('pending', 'uploaded', 'permission_required', 'unavailable', 'failed')),
  source_url text not null,
  title text,
  artist text,
  license_url text,
  license_code text,
  archive_identifier text,
  archive_url text,
  audio_filename text,
  metadata_filename text,
  audio_sha256 text,
  last_checked_at bigint,
  last_error text,
  created_at bigint not null,
  updated_at bigint not null
);

create index if not exists newgrounds_songs_queue_idx
  on public.newgrounds_songs (status, last_checked_at, created_at);

create table if not exists public.level_newgrounds_songs (
  level_id text not null references public.levels(level_id) on delete cascade,
  song_id text not null references public.newgrounds_songs(song_id) on delete cascade,
  created_at bigint not null,
  primary key (level_id, song_id)
);

create index if not exists level_newgrounds_songs_song_idx
  on public.level_newgrounds_songs (song_id, level_id);

alter table public.newgrounds_songs enable row level security;
alter table public.level_newgrounds_songs enable row level security;

revoke all on table public.newgrounds_songs from public, anon, authenticated;
revoke all on table public.level_newgrounds_songs from public, anon, authenticated;
grant all on table public.newgrounds_songs to service_role;
grant all on table public.level_newgrounds_songs to service_role;

notify pgrst, 'reload schema';

-- Preserve the custom-song association in archived level plist metadata,
-- including when a catalogue refresh finds an already-pending level row.
create or replace function public.gdla_merge_custom_song_ids(p_links jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $function$
declare
  changed_rows integer;
begin
  if jsonb_typeof(p_links) <> 'array' then
    raise exception 'Song association input must be a JSON array.';
  end if;
  update public.levels as l
  set metadata_json = coalesce(l.metadata_json, '{}'::jsonb) ||
    jsonb_build_object('customSong', x.song_id)
  from jsonb_to_recordset(p_links) as x(level_id text, song_id text)
  where l.level_id = x.level_id
    and l.status = 'pending'
    and x.song_id ~ '^[0-9]{1,12}$'
    and x.song_id <> '0';
  get diagnostics changed_rows = row_count;
  return changed_rows;
end;
$function$;

revoke all on function public.gdla_merge_custom_song_ids(jsonb) from public;
revoke all on function public.gdla_merge_custom_song_ids(jsonb) from anon;
revoke all on function public.gdla_merge_custom_song_ids(jsonb) from authenticated;
grant execute on function public.gdla_merge_custom_song_ids(jsonb) to service_role;

notify pgrst, 'reload schema';
