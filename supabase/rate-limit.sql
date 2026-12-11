-- Add an atomic, server-side intake rate limiter for the public Edge Function.
create or replace function public.consume_rate_limit(p_ip_hash text, p_now bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare allowed boolean;
begin
  insert into public.rate_limits(ip_hash, window_start, request_count)
  values (p_ip_hash, p_now, 1)
  on conflict (ip_hash) do update
    set window_start = case
          when p_now - public.rate_limits.window_start >= 60000 then p_now
          else public.rate_limits.window_start
        end,
        request_count = case
          when p_now - public.rate_limits.window_start >= 60000 then 1
          else public.rate_limits.request_count + 1
        end;
  select request_count <= 120 into allowed
  from public.rate_limits where ip_hash = p_ip_hash;
  return coalesce(allowed, false);
end;
$$;
revoke all on function public.consume_rate_limit(text, bigint) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, bigint) to service_role;
