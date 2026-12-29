-- pg_cron triggers are retired now that Cloudflare Cron Triggers run the Worker
-- directly (6 * * * * learn, 7 * * * * schedule, * * * * * queue process).
-- Keeping the pg_cron jobs active duplicated every minute/hourly invocation
-- through pg_net against the Vercel URLs that proxy to the Worker.
--
-- The earlier migrations (20261225000003 and 20261226000002) still create these
-- jobs on fresh databases, so this migration removes them deterministically.

do $$
begin
  if exists (
    select 1 from pg_extension where extname = 'pg_cron'
  ) then
    perform cron.unschedule(jobid)
    from cron.job
    where jobname in (
      'hourly-automation-learn',
      'hourly-automation-schedule',
      'minute-automation-queue-process'
    );
  end if;
end
$$;
