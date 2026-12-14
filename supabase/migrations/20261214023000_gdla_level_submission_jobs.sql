-- Distinguish durable creator/profile submissions from branch scans.
-- Both processes share the same server-side queue and status tracking.
alter table public.branch_scan_jobs
  add column if not exists job_type text not null default 'branch_scan'
    check (job_type in ('branch_scan','level_submission')),
  add column if not exists requested_items jsonb not null default '[]'::jsonb;

create index if not exists branch_scan_jobs_type_queue_idx
  on public.branch_scan_jobs (job_type, status, created_at);

notify pgrst, 'reload schema';
