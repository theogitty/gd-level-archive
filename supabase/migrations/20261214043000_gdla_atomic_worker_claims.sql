-- Atomically claim distinct durable jobs so parallel GitHub Actions workers
-- cannot select and process the same queued job.
create or replace function public.gdla_claim_archive_job(
  p_job_type text,
  p_now bigint,
  p_lease_ms bigint
)
returns setof public.branch_scan_jobs
language sql
security definer
set search_path = pg_catalog, public
as $$
  with candidate as (
    select id
    from public.branch_scan_jobs
    where job_type = p_job_type
      and (
        status = 'queued'
        or (
          status = 'running'
          and (lease_until is null or lease_until < p_now)
        )
      )
    order by created_at asc
    for update skip locked
    limit 1
  )
  update public.branch_scan_jobs as job
  set status = 'running',
      started_at = coalesce(job.started_at, p_now),
      updated_at = p_now,
      lease_until = p_now + p_lease_ms,
      attempts = coalesce(job.attempts, 0) + 1
  from candidate
  where job.id = candidate.id
  returning job.*;
$$;

revoke all on function public.gdla_claim_archive_job(text, bigint, bigint)
  from public, anon, authenticated;
grant execute on function public.gdla_claim_archive_job(text, bigint, bigint)
  to service_role;

notify pgrst, 'reload schema';
