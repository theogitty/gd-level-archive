-- Durable server-side branch scan jobs.
-- The browser only creates and watches a job; GitHub Actions workers own execution.
create table if not exists public.branch_scan_jobs (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'queued'
    check (status in ('queued','running','completed','failed','cancelled')),
  requested_profiles jsonb not null default '[]'::jsonb,
  state_json jsonb not null default '{}'::jsonb,
  progress_json jsonb not null default '{}'::jsonb,
  error text,
  created_at bigint not null,
  updated_at bigint not null,
  started_at bigint,
  finished_at bigint,
  lease_until bigint,
  attempts integer not null default 0
);

create index if not exists branch_scan_jobs_queue_idx
  on public.branch_scan_jobs (status, created_at);

create index if not exists branch_scan_jobs_lease_idx
  on public.branch_scan_jobs (status, lease_until)
  where status = 'running';

alter table public.branch_scan_jobs enable row level security;
revoke all on public.branch_scan_jobs from public, anon, authenticated;
grant select, insert, update, delete on public.branch_scan_jobs to service_role;

notify pgrst, 'reload schema';
