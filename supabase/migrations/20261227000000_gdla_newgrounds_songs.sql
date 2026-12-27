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
