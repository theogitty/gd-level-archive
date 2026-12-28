-- Only validated public player records may enter the upload queue.
alter table public.profiles drop constraint if exists profiles_status_check;
alter table public.profiles add constraint profiles_status_check
  check (status in ('pending', 'uploaded', 'failed', 'invalid', 'restricted'));

alter table public.profile_crawl_state
  add column if not exists profiles_invalid bigint not null default 0;
alter table public.profile_crawl_state
  add column if not exists profiles_restricted bigint not null default 0;

notify pgrst, 'reload schema';
